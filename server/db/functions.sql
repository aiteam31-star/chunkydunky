-- =====================================================================
-- Chunky Dunky: atomic business logic as SQL functions.
-- Apply AFTER schema.sql. Called by the API with supabase.rpc(name, args)
-- using the service role. EXECUTE is revoked from anon/authenticated at the
-- bottom, so the browser can never call these directly.
--
-- Error convention: every business-rule failure is
--     RAISE EXCEPTION '<CODE>' USING ERRCODE='P0001', DETAIL='<json>'
-- The API (server/lib/rpc.js) maps <CODE> to an HTTP status (see
-- docs/API_CONTRACT.md "Error codes"). Functions take the acting user id as
-- an argument (p_user / p_buyer / p_admin) because the service role has no
-- auth.uid(); the API passes req.user.id, never a client-supplied id.
-- =====================================================================

-- ---------------------------------------------------------------------
-- helpers
-- ---------------------------------------------------------------------
create or replace function public.fail(p_code text, p_detail jsonb default null)
returns void language plpgsql set search_path = '' as $$
begin
  -- DETAIL = NULL is an error in PL/pgSQL (22004), so only pass it when there is one
  if p_detail is null then
    raise exception '%', p_code using errcode = 'P0001';
  else
    raise exception '%', p_code using errcode = 'P0001', detail = p_detail::text;
  end if;
end $$;

-- 2850000 -> "₹28,50,000" (Indian digit grouping), for system messages
create or replace function public.inr_fmt(n numeric)
returns text language plpgsql immutable set search_path = '' as $$
declare s text := trunc(n)::bigint::text;
begin
  if length(s) <= 3 then return '₹' || s; end if;
  return '₹' || regexp_replace(left(s, length(s) - 3), '(\d)(?=(\d\d)+$)', '\1,', 'g') || ',' || right(s, 3);
end $$;

create or replace function public.product_in_auction(p_product uuid)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.auction_lots l join public.auctions a on a.id = l.auction_id
    where l.product_id = p_product and l.status = 'open' and a.status in ('scheduled','live')
  );
$$;

-- Accepted product deals expire 48h after acceptance (lazy: called before reads/writes that care).
create or replace function public.expire_stale_offers()
returns int language plpgsql set search_path = public, pg_temp as $$
declare n int;
begin
  with e as (
    update public.offer_threads set status = 'expired'
    where status = 'accepted' and kind = 'product' and expires_at is not null and expires_at <= now()
    returning id
  ), m as (
    insert into public.offer_messages (thread_id, kind, body)
    select id, 'system', 'This deal expired. Make a new offer to negotiate again.' from e
  )
  select count(*) into n from e;
  return n;
end $$;

-- Locks a thread row and checks that p_user is one of its two participants.
-- Non-participants get NOT_FOUND (do not reveal that the thread exists).
create or replace function public.thread_lock(p_user uuid, p_thread uuid)
returns public.offer_threads language plpgsql set search_path = public, pg_temp as $$
declare t public.offer_threads;
begin
  select * into t from public.offer_threads where id = p_thread for update;
  if not found or (t.buyer_id <> p_user and t.seller_id <> p_user) then
    perform public.fail('NOT_FOUND');
  end if;
  return t;
end $$;

-- ---------------------------------------------------------------------
-- CART
-- ---------------------------------------------------------------------
-- One row per cart line with the price that will actually be charged and any problem.
--   effective_price = the accepted deal price while the deal is valid, else the list price
--   issue           = null | 'UNAVAILABLE' (sold/hidden/removed/in an auction/own item) | 'DEAL_EXPIRED'
create or replace function public.cart_lines(p_user uuid)
returns table (cart_item_id uuid, product_id uuid, list_price numeric, locked_price numeric, deal_id uuid,
               deal_expires_at timestamptz, effective_price numeric, issue text)
language sql stable set search_path = public, pg_temp as $$
  select c.id, c.product_id, p.price, c.locked_price, c.deal_id, t.expires_at,
         case when d.ok then t.agreed_price else p.price end,
         case
           when p.status <> 'live' or p.is_hidden or s.status <> 'approved' then 'UNAVAILABLE'
           when p.seller_id = c.user_id then 'UNAVAILABLE'
           when public.product_in_auction(p.id) then 'UNAVAILABLE'
           when c.deal_id is not null and not d.ok then 'DEAL_EXPIRED'
           else null
         end
  from public.cart_items c
  join public.products p on p.id = c.product_id
  join public.sellers  s on s.user_id = p.seller_id
  left join public.offer_threads t on t.id = c.deal_id
  cross join lateral (
    select coalesce(t.id is not null and t.status = 'accepted' and t.kind = 'product'
                    and t.expires_at > now() and t.buyer_id = c.user_id and t.product_id = c.product_id, false) as ok
  ) d
  where c.user_id = p_user
  order by c.created_at, c.id;
$$;

-- p_deal is optional: pass an accepted, unexpired offer thread id to buy at the negotiated price.
create or replace function public.add_to_cart(p_user uuid, p_product uuid, p_deal uuid default null)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare p public.products; s public.sellers; t public.offer_threads; v_id uuid; v_locked numeric;
begin
  perform public.expire_stale_offers();
  select * into p from public.products where id = p_product;
  if not found then perform public.fail('NOT_FOUND'); end if;
  select * into s from public.sellers where user_id = p.seller_id;
  if p.status <> 'live' or p.is_hidden or s.status <> 'approved' or public.product_in_auction(p.id) then
    perform public.fail('ITEM_UNAVAILABLE');
  end if;
  if p.seller_id = p_user then perform public.fail('OWN_ITEM'); end if;

  if p_deal is not null then
    select * into t from public.offer_threads where id = p_deal;
    if not found or t.buyer_id is distinct from p_user or t.kind <> 'product' or t.product_id is distinct from p_product then
      perform public.fail('DEAL_INVALID');
    end if;
    if t.status <> 'accepted' or t.expires_at is null or t.expires_at <= now() then
      perform public.fail('DEAL_EXPIRED');
    end if;
    v_locked := t.agreed_price;
  else
    -- re-adding a plain item clears a stale/expired deal lock on that line
    update public.cart_items c set locked_price = null, deal_id = null
     where c.user_id = p_user and c.product_id = p_product and c.deal_id is not null
       and not exists (select 1 from public.offer_threads x
                       where x.id = c.deal_id and x.status = 'accepted' and x.expires_at > now());
  end if;

  insert into public.cart_items (user_id, product_id, locked_price, deal_id)
  values (p_user, p_product, v_locked, p_deal)
  on conflict (user_id, product_id) do update
    set locked_price = coalesce(excluded.locked_price, public.cart_items.locked_price),
        deal_id      = coalesce(excluded.deal_id,      public.cart_items.deal_id)
  returning id into v_id;
  return jsonb_build_object('cart_item_id', v_id);
end $$;

-- The API charges the simulated payment for p_expected_total first, then calls this.
-- If this raises, the API refunds the payment. Everything here is one transaction.
create or replace function public.checkout(p_user uuid, p_payment_ref text, p_expected_total numeric,
                                           p_shipping jsonb default '{}'::jsonb, p_provider text default 'simulated')
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare v_bad jsonb; v_total numeric; v_order uuid;
begin
  perform public.expire_stale_offers();
  if not exists (select 1 from public.cart_items where user_id = p_user) then
    perform public.fail('EMPTY_CART');
  end if;

  -- lock the products being bought (stable order => no deadlocks); a concurrent buyer waits, then sees them sold
  perform 1 from public.products p
   where p.id in (select product_id from public.cart_items where user_id = p_user)
   order by p.id for update;

  select jsonb_agg(jsonb_build_object('product_id', product_id, 'issue', issue)) into v_bad
    from public.cart_lines(p_user) where issue is not null;
  if v_bad is not null then perform public.fail('CART_INVALID', jsonb_build_object('items', v_bad)); end if;

  select sum(effective_price) into v_total from public.cart_lines(p_user);
  if v_total is distinct from p_expected_total then
    perform public.fail('TOTAL_MISMATCH', jsonb_build_object('total', v_total));
  end if;

  insert into public.orders (user_id, total, payment_provider, payment_ref, shipping)
  values (p_user, v_total, p_provider, p_payment_ref, coalesce(p_shipping, '{}'::jsonb))
  returning id into v_order;

  insert into public.order_items (order_id, product_id, seller_id, deal_id, title, brand, image, price)
  select v_order, p.id, p.seller_id, case when l.effective_price <> l.list_price then l.deal_id end,
         p.name, p.brand, p.images_json ->> 0, l.effective_price
    from public.cart_lines(p_user) l join public.products p on p.id = l.product_id;

  update public.products set status = 'sold'
   where id in (select product_id from public.cart_items where user_id = p_user);

  update public.offer_threads set status = 'completed'
   where id in (select deal_id from public.cart_items where user_id = p_user and deal_id is not null)
     and status = 'accepted';

  -- every other open negotiation on these pieces is over
  with closed as (
    update public.offer_threads set status = 'declined'
     where kind = 'product' and status in ('open','accepted')
       and product_id in (select product_id from public.cart_items where user_id = p_user)
    returning id
  )
  insert into public.offer_messages (thread_id, kind, body)
  select id, 'system', 'This item has been sold.' from closed;

  delete from public.cart_items where user_id = p_user;
  return jsonb_build_object('order_id', v_order, 'total', v_total);
end $$;

-- ---------------------------------------------------------------------
-- NEGOTIATION (product offers; the same machinery serves flex quotes and auction deals)
-- ---------------------------------------------------------------------
create or replace function public.submit_offer(p_buyer uuid, p_product uuid, p_amount numeric, p_message text default '')
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare p public.products; s public.sellers; v_thread uuid; v_existing uuid; v_min numeric;
begin
  perform public.expire_stale_offers();
  select * into p from public.products where id = p_product;
  if not found then perform public.fail('NOT_FOUND'); end if;
  select * into s from public.sellers where user_id = p.seller_id;
  if p.status <> 'live' or p.is_hidden or s.status <> 'approved' then perform public.fail('ITEM_UNAVAILABLE'); end if;
  if p.seller_id = p_buyer then perform public.fail('OWN_ITEM'); end if;
  if public.product_in_auction(p.id) then perform public.fail('IN_AUCTION'); end if;
  if p_amount is null or p_amount <= 0 then perform public.fail('VALIDATION', jsonb_build_object('field', 'amount')); end if;
  if p_amount > p.price then perform public.fail('OFFER_ABOVE_PRICE', jsonb_build_object('list_price', p.price)); end if;
  v_min := ceil(p.price * 0.2);
  if p_amount < v_min then perform public.fail('OFFER_TOO_LOW', jsonb_build_object('min_amount', v_min)); end if;

  select id into v_existing from public.offer_threads
   where kind = 'product' and product_id = p.id and buyer_id = p_buyer and status in ('open','accepted');
  if found then perform public.fail('OFFER_EXISTS', jsonb_build_object('thread_id', v_existing)); end if;

  begin
    insert into public.offer_threads (kind, product_id, buyer_id, seller_id, status, list_price, last_offer_amount, last_offer_by,
                                      subject_title, subject_brand, subject_image)
    values ('product', p.id, p_buyer, p.seller_id, 'open', p.price, p_amount, p_buyer,
            p.name, p.brand, p.images_json ->> 0)
    returning id into v_thread;
  exception when unique_violation then
    select id into v_existing from public.offer_threads
     where kind = 'product' and product_id = p.id and buyer_id = p_buyer and status in ('open','accepted');
    perform public.fail('OFFER_EXISTS', jsonb_build_object('thread_id', v_existing));
  end;

  insert into public.offer_messages (thread_id, sender_id, kind, amount, body)
  values (v_thread, p_buyer, 'offer', p_amount, left(coalesce(p_message, ''), 2000));
  return jsonb_build_object('thread_id', v_thread);
end $$;

-- Plain chat message. Allowed on open/accepted/completed threads.
create or replace function public.offer_text(p_user uuid, p_thread uuid, p_body text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare t public.offer_threads; v_msg uuid;
begin
  t := public.thread_lock(p_user, p_thread);
  if t.status in ('declined','expired') then perform public.fail('THREAD_CLOSED'); end if;
  if p_body is null or char_length(trim(p_body)) = 0 or char_length(p_body) > 2000 then
    perform public.fail('VALIDATION', jsonb_build_object('field', 'body'));
  end if;
  insert into public.offer_messages (thread_id, sender_id, kind, body) values (t.id, p_user, 'text', trim(p_body))
  returning id into v_msg;
  update public.offer_threads set last_message_at = clock_timestamp() where id = t.id;
  return jsonb_build_object('message_id', v_msg, 'thread_id', t.id);
end $$;

-- Counter-offer. Turn-based: you cannot counter your own latest offer.
create or replace function public.offer_counter(p_user uuid, p_thread uuid, p_amount numeric, p_body text default '')
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare t public.offer_threads;
begin
  perform public.expire_stale_offers();
  t := public.thread_lock(p_user, p_thread);
  if t.kind = 'auction' then perform public.fail('THREAD_NOT_NEGOTIABLE'); end if;
  if t.status <> 'open' then perform public.fail('THREAD_CLOSED'); end if;
  if t.last_offer_by is not distinct from p_user then perform public.fail('NOT_YOUR_TURN'); end if;
  if p_amount is null or p_amount <= 0 or p_amount > 1000000000 then
    perform public.fail('VALIDATION', jsonb_build_object('field', 'amount'));
  end if;
  if t.kind = 'product' then
    if p_amount > t.list_price then perform public.fail('OFFER_ABOVE_PRICE', jsonb_build_object('list_price', t.list_price)); end if;
    if p_amount < ceil(t.list_price * 0.2) then
      perform public.fail('OFFER_TOO_LOW', jsonb_build_object('min_amount', ceil(t.list_price * 0.2)));
    end if;
    if not exists (select 1 from public.products where id = t.product_id and status = 'live' and not is_hidden) then
      perform public.fail('ITEM_UNAVAILABLE');
    end if;
  end if;
  insert into public.offer_messages (thread_id, sender_id, kind, amount, body)
  values (t.id, p_user, 'counter', p_amount, left(coalesce(p_body, ''), 2000));
  update public.offer_threads
     set last_offer_amount = p_amount, last_offer_by = p_user, last_message_at = clock_timestamp()
   where id = t.id;
  return jsonb_build_object('thread_id', t.id);
end $$;

-- Accept the OTHER party's latest offer/counter. Product deals lock the price for 48 hours.
create or replace function public.offer_accept(p_user uuid, p_thread uuid)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare t public.offer_threads; v_exp timestamptz;
begin
  perform public.expire_stale_offers();
  t := public.thread_lock(p_user, p_thread);
  if t.kind = 'auction' then perform public.fail('THREAD_NOT_NEGOTIABLE'); end if;
  if t.status <> 'open' then perform public.fail('THREAD_CLOSED'); end if;
  if t.last_offer_amount is null or t.last_offer_by is not distinct from p_user then perform public.fail('NOT_YOUR_TURN'); end if;
  if t.kind = 'product' then
    if not exists (select 1 from public.products where id = t.product_id and status = 'live' and not is_hidden) then
      perform public.fail('ITEM_UNAVAILABLE');
    end if;
    v_exp := now() + interval '48 hours';
  end if;
  update public.offer_threads
     set status = 'accepted', agreed_price = t.last_offer_amount, expires_at = v_exp, last_message_at = clock_timestamp()
   where id = t.id;
  insert into public.offer_messages (thread_id, sender_id, kind, amount, body)
  values (t.id, p_user, 'system', t.last_offer_amount,
          case when t.kind = 'product'
               then 'Deal accepted at ' || public.inr_fmt(t.last_offer_amount) || '. The price is locked for 48 hours: the buyer can add the item to the cart at this price.'
               else 'Quote accepted at ' || public.inr_fmt(t.last_offer_amount) || '. Use this chat to agree the next steps.' end);
  if t.kind = 'flex' then update public.flex_quotes set status = 'accepted' where thread_id = t.id; end if;
  return jsonb_build_object('thread_id', t.id, 'agreed_price', t.last_offer_amount, 'expires_at', v_exp);
end $$;

-- Decline / withdraw. Either participant, while the thread is open or an accepted deal is still unused.
create or replace function public.offer_decline(p_user uuid, p_thread uuid, p_body text default '')
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare t public.offer_threads;
begin
  t := public.thread_lock(p_user, p_thread);
  if t.status not in ('open','accepted') then perform public.fail('THREAD_CLOSED'); end if;
  update public.offer_threads set status = 'declined', last_message_at = clock_timestamp() where id = t.id;
  insert into public.offer_messages (thread_id, sender_id, kind, body)
  values (t.id, p_user, 'system', case when nullif(trim(coalesce(p_body, '')), '') is null then 'Negotiation closed.' else left(trim(p_body), 2000) end);
  delete from public.cart_items where deal_id = t.id;
  if t.kind = 'flex' then update public.flex_quotes set status = 'declined' where thread_id = t.id; end if;
  return jsonb_build_object('thread_id', t.id);
end $$;

-- The winner pays the agreed price for an auction lot (simulated payment done by the API first).
create or replace function public.complete_auction_deal(p_user uuid, p_thread uuid, p_payment_ref text, p_expected_total numeric,
                                                        p_shipping jsonb default '{}'::jsonb, p_provider text default 'simulated')
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare t public.offer_threads; l public.auction_lots; v_order uuid;
begin
  t := public.thread_lock(p_user, p_thread);
  if t.buyer_id <> p_user then perform public.fail('FORBIDDEN'); end if;
  if t.kind <> 'auction' then perform public.fail('NOT_AUCTION_DEAL'); end if;
  if t.status not in ('open','accepted') then perform public.fail('THREAD_CLOSED'); end if;
  if t.agreed_price is distinct from p_expected_total then
    perform public.fail('TOTAL_MISMATCH', jsonb_build_object('total', t.agreed_price));
  end if;
  select * into l from public.auction_lots where id = t.lot_id;
  insert into public.orders (user_id, total, payment_provider, payment_ref, shipping)
  values (p_user, t.agreed_price, p_provider, p_payment_ref, coalesce(p_shipping, '{}'::jsonb)) returning id into v_order;
  insert into public.order_items (order_id, lot_id, seller_id, deal_id, title, brand, image, price)
  values (v_order, t.lot_id, null, t.id, coalesce(l.title, t.subject_title), coalesce(l.brand, t.subject_brand),
          coalesce(l.images_json ->> 0, t.subject_image), t.agreed_price);
  update public.offer_threads set status = 'completed', last_message_at = clock_timestamp() where id = t.id;
  insert into public.offer_messages (thread_id, sender_id, kind, amount, body)
  values (t.id, p_user, 'system', t.agreed_price, 'Payment received (' || public.inr_fmt(t.agreed_price) || '). Order placed.');
  return jsonb_build_object('order_id', v_order, 'total', t.agreed_price);
end $$;

-- ---------------------------------------------------------------------
-- AUCTIONS
-- ---------------------------------------------------------------------
-- Settles ONE lot (winner deal thread when the reserve is met, else 'unsold'). Used when a lot's own end time passes
-- (anti-sniping extends lots independently) and by settle_auction for an admin stop (p_force).
-- Lock order everywhere: auction row, then lot row.
create or replace function public.settle_lot(p_lot uuid, p_force boolean default false)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare l public.auction_lots; a public.auctions; v_aid uuid; v_admin uuid;
begin
  select auction_id into v_aid from public.auction_lots where id = p_lot;
  if not found then perform public.fail('NOT_FOUND'); end if;
  select * into a from public.auctions where id = v_aid for share;
  select * into l from public.auction_lots where id = p_lot for update;
  if l.status <> 'open' then return jsonb_build_object('lot', p_lot, 'status', l.status); end if;
  -- a bid may have extended the lot between the caller's check and our lock: honour the new end time
  if not p_force and l.ends_at > now() then return jsonb_build_object('lot', p_lot, 'status', 'open'); end if;

  if l.current_bid is not null and l.reserve_met and l.current_bidder_id is not null then
    v_admin := coalesce(a.created_by, (select id from public.profiles where role = 'admin' order by created_at limit 1));
    if v_admin is null then perform public.fail('NO_ADMIN'); end if;
    update public.auction_lots set status = 'sold', winner_id = l.current_bidder_id, final_price = l.current_bid where id = l.id;
    with th as (
      insert into public.offer_threads (kind, lot_id, buyer_id, seller_id, status, list_price, agreed_price, last_offer_amount,
                                        subject_title, subject_brand, subject_image)
      values ('auction', l.id, l.current_bidder_id, v_admin, 'open', l.current_bid, l.current_bid, l.current_bid,
              l.title, l.brand, l.images_json ->> 0)
      returning id
    )
    insert into public.offer_messages (thread_id, sender_id, kind, amount, body)
    select th.id, null, 'system', l.current_bid,
           'Congratulations! You won "' || l.title || '" with a bid of ' || public.inr_fmt(l.current_bid)
           || '. Chat with the Chunky Dunky team here, then pay for the lot from this thread to complete the purchase.'
    from th;
    if l.product_id is not null then update public.products set status = 'sold' where id = l.product_id; end if;
    return jsonb_build_object('lot', p_lot, 'status', 'sold');
  end if;

  update public.auction_lots set status = 'unsold' where id = l.id;
  return jsonb_build_object('lot', p_lot, 'status', 'unsold');
end $$;

-- Ends the auction now (admin "stop") or finalises it once every lot has been settled.
create or replace function public.settle_auction(p_auction uuid)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare a public.auctions; l record; v_sold int; v_unsold int;
begin
  select * into a from public.auctions where id = p_auction for update;
  if not found then perform public.fail('NOT_FOUND'); end if;
  if a.status = 'ended' then return jsonb_build_object('status', 'ended', 'sold', 0, 'unsold', 0); end if;

  for l in select id from public.auction_lots where auction_id = p_auction and status = 'open' order by position, created_at loop
    perform public.settle_lot(l.id, true);
  end loop;

  update public.auctions set status = 'ended' where id = p_auction;
  select count(*) filter (where status = 'sold'), count(*) filter (where status = 'unsold')
    into v_sold, v_unsold from public.auction_lots where auction_id = p_auction;
  insert into public.audit_log (actor_id, action, entity, entity_id, meta)
  values (null, 'auction.settled', 'auction', p_auction::text, jsonb_build_object('sold', v_sold, 'unsold', v_unsold));
  return jsonb_build_object('status', 'ended', 'sold', v_sold, 'unsold', v_unsold);
end $$;

-- Time-driven transitions. Called by the API before auction reads/passes, and every minute by pg_cron.
create or replace function public.tick_auctions()
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare r record; v_started int; v_lots int := 0; v_ended int := 0;
begin
  update public.auctions a set status = 'live'
   where a.status = 'scheduled' and a.starts_at <= now()
     and exists (select 1 from public.auction_lots l where l.auction_id = a.id);
  get diagnostics v_started = row_count;

  -- every lot whose own end time has passed is settled now (winner deal thread for lots that met the reserve)
  for r in
    select l.id from public.auction_lots l join public.auctions a on a.id = l.auction_id
     where a.status = 'live' and l.status = 'open' and l.ends_at <= now()
     order by l.ends_at, l.position
  loop
    perform public.settle_lot(r.id);
    v_lots := v_lots + 1;
  end loop;

  -- an auction with no open lots left is over
  for r in
    select a.id from public.auctions a
     where a.status = 'live' and not exists (select 1 from public.auction_lots l where l.auction_id = a.id and l.status = 'open')
  loop
    perform public.settle_auction(r.id);
    v_ended := v_ended + 1;
  end loop;
  return jsonb_build_object('started', v_started, 'lots_settled', v_lots, 'settled', v_ended);
end $$;

-- Admin lifecycle: publish (draft->scheduled), unpublish (scheduled->draft, only before any pass is sold),
-- start (scheduled->live now), stop (live->ended now, settles lots).
create or replace function public.auction_admin_action(p_admin uuid, p_auction uuid, p_action text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare a public.auctions; v_status text;
begin
  select * into a from public.auctions where id = p_auction for update;
  if not found then perform public.fail('NOT_FOUND'); end if;

  if p_action = 'publish' then
    if a.status <> 'draft' then perform public.fail('BAD_STATE', jsonb_build_object('status', a.status)); end if;
    if not exists (select 1 from public.auction_lots where auction_id = a.id) then perform public.fail('NO_LOTS'); end if;
    if a.ends_at <= now() then perform public.fail('VALIDATION', jsonb_build_object('field', 'ends_at', 'reason', 'must be in the future')); end if;
    update public.auctions set status = 'scheduled' where id = a.id;

  elsif p_action = 'unpublish' then
    if a.status <> 'scheduled' then perform public.fail('BAD_STATE', jsonb_build_object('status', a.status)); end if;
    if exists (select 1 from public.auction_passes where auction_id = a.id) then perform public.fail('HAS_PASSES'); end if;
    update public.auctions set status = 'draft' where id = a.id;

  elsif p_action = 'start' then
    if a.status <> 'scheduled' then perform public.fail('BAD_STATE', jsonb_build_object('status', a.status)); end if;
    if a.ends_at <= now() then perform public.fail('VALIDATION', jsonb_build_object('field', 'ends_at', 'reason', 'must be in the future')); end if;
    update public.auctions set status = 'live', starts_at = least(starts_at, now()) where id = a.id;

  elsif p_action = 'stop' then
    if a.status <> 'live' then perform public.fail('BAD_STATE', jsonb_build_object('status', a.status)); end if;
    update public.auction_lots set ends_at = least(ends_at, now()) where auction_id = a.id and status = 'open';
    update public.auctions set ends_at = greatest(starts_at + interval '1 millisecond', least(ends_at, now())) where id = a.id;
    perform public.settle_auction(a.id);

  else
    perform public.fail('VALIDATION', jsonb_build_object('field', 'action'));
  end if;

  select status into v_status from public.auctions where id = a.id;
  insert into public.audit_log (actor_id, action, entity, entity_id, meta)
  values (p_admin, 'auction.' || p_action, 'auction', a.id::text, jsonb_build_object('status', v_status));
  return jsonb_build_object('status', v_status);
end $$;

-- Buy a pass (the API has already charged p_amount via the simulated provider).
create or replace function public.reserve_pass(p_user uuid, p_auction uuid, p_payment_ref text, p_amount numeric)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare a public.auctions; v_pass uuid;
begin
  perform public.tick_auctions();
  if exists (select 1 from public.profiles where id = p_user and role = 'admin') then perform public.fail('FORBIDDEN'); end if;
  select * into a from public.auctions where id = p_auction for share;
  if not found or a.status = 'draft' then perform public.fail('NOT_FOUND'); end if;
  if a.status = 'ended' then perform public.fail('AUCTION_ENDED'); end if;
  if p_amount is distinct from a.pass_token_amount then
    perform public.fail('AMOUNT_MISMATCH', jsonb_build_object('pass_token_amount', a.pass_token_amount));
  end if;
  insert into public.auction_passes (auction_id, user_id, payment_ref, amount)
  values (a.id, p_user, p_payment_ref, a.pass_token_amount)
  on conflict (auction_id, user_id) do nothing
  returning id into v_pass;
  if v_pass is null then perform public.fail('ALREADY_HAS_PASS'); end if;
  return jsonb_build_object('pass_id', v_pass);
end $$;

-- THE bid. Validated and applied under a row lock so concurrent bids cannot corrupt a lot.
create or replace function public.place_bid(p_user uuid, p_lot uuid, p_amount numeric)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare a public.auctions; l public.auction_lots; v_aid uuid; v_min numeric; v_base numeric;
        v_label text; v_end timestamptz; v_bid uuid; v_seller uuid; v_met boolean;
begin
  select auction_id into v_aid from public.auction_lots where id = p_lot;
  if not found then perform public.fail('NOT_FOUND'); end if;
  select * into a from public.auctions where id = v_aid for share;       -- lock order: auction, then lot
  if a.status = 'draft' then perform public.fail('NOT_FOUND'); end if;
  select * into l from public.auction_lots where id = p_lot for update;

  if exists (select 1 from public.profiles where id = p_user and role = 'admin') then perform public.fail('FORBIDDEN'); end if;
  if a.status = 'ended' or l.status <> 'open' then perform public.fail('LOT_ENDED'); end if;
  if now() < a.starts_at then perform public.fail('AUCTION_NOT_LIVE', jsonb_build_object('starts_at', a.starts_at)); end if;
  if now() >= l.ends_at then perform public.fail('LOT_ENDED'); end if;
  if not exists (select 1 from public.auction_passes where auction_id = a.id and user_id = p_user and status = 'active') then
    perform public.fail('NO_PASS');
  end if;
  if l.product_id is not null then
    select seller_id into v_seller from public.products where id = l.product_id;
    if v_seller = p_user then perform public.fail('OWN_ITEM'); end if;
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 9999999999 then
    perform public.fail('VALIDATION', jsonb_build_object('field', 'amount'));
  end if;
  if l.current_bidder_id = p_user then perform public.fail('ALREADY_LEADING'); end if;

  v_min := case when l.current_bid is null then l.starting_bid else l.current_bid + l.min_increment end;
  if p_amount < v_min then
    perform public.fail('BID_TOO_LOW', jsonb_build_object('min_next_bid', v_min, 'current_bid', l.current_bid));
  end if;

  select bidder_label into v_label from public.profiles where id = p_user;  -- random pseudonym, NOT derived from the user id
  insert into public.bids (lot_id, user_id, amount, bidder_label) values (l.id, p_user, p_amount, v_label) returning id into v_bid;

  select base_bid into v_base from public.auction_lot_reserves where lot_id = l.id;
  v_met := l.reserve_met or v_base is null or p_amount >= v_base;

  -- anti-sniping: a bid inside the window pushes this lot's end out
  v_end := l.ends_at;
  if a.snipe_extension_seconds > 0 and l.ends_at - now() <= make_interval(secs => a.snipe_window_seconds) then
    v_end := greatest(l.ends_at, now() + make_interval(secs => a.snipe_extension_seconds));
  end if;

  update public.auction_lots
     set current_bid = p_amount, current_bidder_id = p_user, current_bidder_label = v_label,
         bid_count = bid_count + 1, reserve_met = v_met, ends_at = v_end
   where id = l.id;

  return jsonb_build_object('bid_id', v_bid, 'amount', p_amount, 'min_next_bid', p_amount + l.min_increment,
                            'ends_at', v_end, 'extended', v_end > l.ends_at, 'reserve_met', v_met, 'bidder_label', v_label);
end $$;

-- ---------------------------------------------------------------------
-- FLEX WALL
-- ---------------------------------------------------------------------
create or replace function public.flex_send_quote(p_buyer uuid, p_item uuid, p_amount numeric, p_message text default '')
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare i public.flex_items; v_thread uuid; v_quote uuid; v_existing uuid;
begin
  select * into i from public.flex_items where id = p_item;
  if not found or i.visibility <> 'public' or i.status <> 'active'
     or not exists (select 1 from public.flex_profiles fp where fp.user_id = i.owner_id and fp.is_public) then
    perform public.fail('NOT_FOUND');
  end if;
  if i.owner_id = p_buyer then perform public.fail('OWN_ITEM'); end if;
  if p_amount is null or p_amount <= 0 or p_amount > 1000000000 then
    perform public.fail('VALIDATION', jsonb_build_object('field', 'amount'));
  end if;
  select id into v_existing from public.offer_threads
   where kind = 'flex' and flex_item_id = i.id and buyer_id = p_buyer and status in ('open','accepted');
  if found then perform public.fail('OFFER_EXISTS', jsonb_build_object('thread_id', v_existing)); end if;

  begin
    insert into public.offer_threads (kind, flex_item_id, buyer_id, seller_id, status, last_offer_amount, last_offer_by,
                                      subject_title, subject_brand, subject_image)
    values ('flex', i.id, p_buyer, i.owner_id, 'open', p_amount, p_buyer, i.title, i.brand, i.images_json ->> 0)
    returning id into v_thread;
  exception when unique_violation then
    select id into v_existing from public.offer_threads
     where kind = 'flex' and flex_item_id = i.id and buyer_id = p_buyer and status in ('open','accepted');
    perform public.fail('OFFER_EXISTS', jsonb_build_object('thread_id', v_existing));
  end;

  insert into public.offer_messages (thread_id, sender_id, kind, amount, body)
  values (v_thread, p_buyer, 'offer', p_amount, left(coalesce(p_message, ''), 1000));
  insert into public.flex_quotes (item_id, buyer_id, amount, message, thread_id)
  values (i.id, p_buyer, p_amount, left(coalesce(p_message, ''), 1000), v_thread) returning id into v_quote;
  return jsonb_build_object('quote_id', v_quote, 'thread_id', v_thread);
end $$;

create or replace function public.flex_toggle_like(p_user uuid, p_item uuid, p_like boolean)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare i public.flex_items; v_count int;
begin
  select * into i from public.flex_items where id = p_item;
  if not found or (i.owner_id <> p_user and (i.visibility <> 'public' or i.status <> 'active'
       or not exists (select 1 from public.flex_profiles fp where fp.user_id = i.owner_id and fp.is_public))) then
    perform public.fail('NOT_FOUND');
  end if;
  if p_like then
    insert into public.flex_likes (user_id, item_id) values (p_user, p_item) on conflict do nothing;
  else
    delete from public.flex_likes where user_id = p_user and item_id = p_item;
  end if;
  select like_count into v_count from public.flex_items where id = p_item;
  return jsonb_build_object('liked', p_like, 'like_count', v_count);
end $$;

-- ---------------------------------------------------------------------
-- ADMIN
-- ---------------------------------------------------------------------
-- Approving a seller also promotes the profile to role 'seller' (atomically). Suspending demotes it.
create or replace function public.admin_set_seller_status(p_admin uuid, p_user uuid, p_status text, p_verified boolean default null)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
begin
  if p_status not in ('pending','approved','suspended') then perform public.fail('VALIDATION', jsonb_build_object('field', 'status')); end if;
  update public.sellers set status = p_status, verified = coalesce(p_verified, verified) where user_id = p_user;
  if not found then perform public.fail('NOT_FOUND'); end if;
  if p_status = 'approved' then
    update public.profiles set role = 'seller' where id = p_user and role = 'customer';
  else
    update public.profiles set role = 'customer' where id = p_user and role = 'seller';
  end if;
  insert into public.audit_log (actor_id, action, entity, entity_id, meta)
  values (p_admin, 'seller.' || p_status, 'seller', p_user::text, jsonb_build_object('verified', p_verified));
  return jsonb_build_object('user_id', p_user, 'status', p_status);
end $$;

-- ---------------------------------------------------------------------
-- LOCKDOWN: only the service role (the API) may execute these
-- ---------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;
grant  execute on all functions in schema public to service_role;
