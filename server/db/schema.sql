-- =====================================================================
-- Chunky Dunky: database schema (Supabase Postgres 17)
-- Source of truth. Applied through Supabase migrations; also safe to paste
-- into the Supabase SQL editor on an EMPTY project (it is not re-runnable
-- on a project that already has these tables).
--
-- Order of the files:  schema.sql  ->  functions.sql  ->  seed.sql
--
-- Design rules
--  * All money is numeric(12,2) in INR. All times are timestamptz (UTC).
--  * The Express API talks to Postgres with the SECRET (service_role) key,
--    which bypasses RLS. RLS is a second safety net: it is enabled on every
--    table, anon/authenticated get SELECT only (never INSERT/UPDATE/DELETE),
--    and only the tables the browser must read (Realtime) are granted.
--  * Anything that must be atomic is a SQL function in functions.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. PEOPLE
-- ---------------------------------------------------------------------
-- Random, non-derivable, unique pseudonym shown on public bids ("Bidder K7M3Q"). Created before the table that uses it
-- as a column default (plpgsql only resolves the table when the function runs).
create or replace function public.gen_bidder_label()
returns text language plpgsql set search_path = public, pg_temp as $$
declare v text; alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; i int;
begin
  loop
    v := 'Bidder ';
    for i in 1..5 loop v := v || substr(alphabet, 1 + floor(random() * 32)::int, 1); end loop;
    exit when not exists (select 1 from public.profiles where bidder_label = v);
  end loop;
  return v;
end $$;

create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  name        text not null default '',
  email       text not null default '',
  role        text not null default 'customer' check (role in ('customer','seller','admin')),
  status      text not null default 'active'   check (status in ('active','suspended')),
  bidder_label text not null default public.gen_bidder_label(),
  created_at  timestamptz not null default now()
);
create unique index profiles_bidder_label_key on public.profiles (bidder_label);
create unique index profiles_email_key on public.profiles (lower(email)) where email <> '';

-- Every new auth user gets a profile. The role is ALWAYS 'customer' here;
-- client-supplied metadata can never grant seller/admin.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, name, role)
  values (
    new.id,
    coalesce(new.email, ''),
    left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'name'), ''), split_part(coalesce(new.email, ''), '@', 1)), 80),
    'customer'
  )
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create table public.sellers (
  user_id        uuid primary key references public.profiles(id) on delete cascade,
  slug           text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  store_name     text not null,
  city           text not null default '',
  bio            text not null default '',
  initials       text not null default '',
  since          int,
  rating         numeric(3,2) not null default 0 check (rating between 0 and 5),
  reviews_count  int not null default 0 check (reviews_count >= 0),
  verified       boolean not null default false,
  status         text not null default 'pending' check (status in ('pending','approved','suspended')),
  payout_info    jsonb not null default '{}'::jsonb,   -- PRIVATE: never selectable by anon/authenticated
  created_at     timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2. CATALOG
-- ---------------------------------------------------------------------
create table public.products (
  id             uuid primary key default gen_random_uuid(),
  seller_id      uuid not null references public.sellers(user_id) on delete restrict,
  category       text not null check (category in ('sneakers','jackets','hoodies','tshirts','watches','accessories')),
  brand          text not null,
  name           text not null,
  description    text not null default '',
  size           text not null default '',
  condition      text not null check (condition in ('Brand New','Like New','Gently Used','Used')),
  price          numeric(12,2) not null check (price > 0),
  retail         numeric(12,2) check (retail is null or retail > 0),
  images_json    jsonb not null default '[]'::jsonb check (jsonb_typeof(images_json) = 'array'),
  tryon_type     text check (tryon_type in ('top','shoes','watch','glasses','bag','belt')),
  verified       boolean not null default false,        -- "Chunky Dunky verified" tag, set by admin
  status         text not null default 'pending' check (status in ('pending','live','sold','rejected')),
  is_hidden      boolean not null default false,        -- seller can hide a live product
  reject_reason  text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index products_listing_idx  on public.products (status, is_hidden, created_at desc);
create index products_seller_idx   on public.products (seller_id, status);
create index products_category_idx on public.products (category);
create index products_brand_idx    on public.products (lower(brand));

create table public.wishlist_items (
  user_id     uuid not null references public.profiles(id) on delete cascade,
  product_id  uuid not null references public.products(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (user_id, product_id)
);

-- ---------------------------------------------------------------------
-- 3. FLEX WALL (profiles and items are needed by threads, so they come early)
-- ---------------------------------------------------------------------
create table public.flex_profiles (
  user_id         uuid primary key references public.profiles(id) on delete cascade,
  handle          text not null unique check (handle ~ '^[a-z0-9_]{3,24}$'),
  headline        text not null default '',
  bio             text not null default '',
  avatar_url      text,
  city            text not null default '',
  is_public       boolean not null default true,
  hidden_by_admin boolean not null default false,   -- sticky moderation flag (see trigger flex_profiles_moderation)
  follower_count  int not null default 0 check (follower_count >= 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table public.flex_items (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references public.profiles(id) on delete cascade,
  title        text not null,
  brand        text not null default '',
  images_json  jsonb not null default '[]'::jsonb check (jsonb_typeof(images_json) = 'array'),
  note         text not null default '',
  est_value    numeric(12,2) not null default 0 check (est_value >= 0),   -- drives the "Top collections" ranking
  visibility   text not null default 'public' check (visibility in ('public','private')),
  status       text not null default 'active' check (status in ('active','removed')),  -- 'removed' = admin moderation
  like_count   int not null default 0 check (like_count >= 0),
  created_at   timestamptz not null default now()
);
create index flex_items_owner_idx on public.flex_items (owner_id, created_at desc);
create index flex_items_feed_idx  on public.flex_items (created_at desc) where visibility = 'public' and status = 'active';

-- ---------------------------------------------------------------------
-- 4. AUCTIONS
-- ---------------------------------------------------------------------
create table public.auctions (
  id                       uuid primary key default gen_random_uuid(),
  title                    text not null,
  description              text not null default '',
  cover_image              text,
  starts_at                timestamptz not null,
  ends_at                  timestamptz not null,
  status                   text not null default 'draft' check (status in ('draft','scheduled','live','ended')),
  pass_token_amount        numeric(12,2) not null default 0 check (pass_token_amount >= 0),
  snipe_window_seconds     int not null default 120 check (snipe_window_seconds >= 0),   -- bid inside this window ...
  snipe_extension_seconds  int not null default 120 check (snipe_extension_seconds >= 0), -- ... pushes the lot's end to now()+this
  created_by               uuid references public.profiles(id) on delete set null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index auctions_status_idx on public.auctions (status, starts_at);

create table public.auction_lots (
  id                    uuid primary key default gen_random_uuid(),
  auction_id            uuid not null references public.auctions(id) on delete cascade,
  product_id            uuid references public.products(id) on delete set null,   -- optional link to a store product
  position              int not null default 0,
  title                 text not null,
  brand                 text not null default '',
  description           text not null default '',
  images_json           jsonb not null default '[]'::jsonb check (jsonb_typeof(images_json) = 'array'),
  starting_bid          numeric(12,2) not null check (starting_bid > 0),
  min_increment         numeric(12,2) not null default 1000 check (min_increment > 0),
  current_bid           numeric(12,2),                     -- null until the first bid
  current_bidder_id     uuid references public.profiles(id) on delete set null,
  current_bidder_label  text,                              -- anonymised label shown publicly, e.g. "Bidder 4F2A"
  bid_count             int not null default 0,
  reserve_met           boolean not null default false,    -- public flag; the reserve amount itself is private
  ends_at               timestamptz,                       -- filled from the auction by trigger; extended by anti-sniping
  status                text not null default 'open' check (status in ('open','sold','unsold')),
  winner_id             uuid references public.profiles(id) on delete set null,
  final_price           numeric(12,2),
  created_at            timestamptz not null default now()
);
create index auction_lots_auction_idx on public.auction_lots (auction_id, position);
create index auction_lots_product_idx on public.auction_lots (product_id) where product_id is not null;

-- PRIVATE table: the reserve ("base bid") must never reach the browser.
create table public.auction_lot_reserves (
  lot_id    uuid primary key references public.auction_lots(id) on delete cascade,
  base_bid  numeric(12,2) not null check (base_bid > 0)
);

create table public.auction_passes (
  id           uuid primary key default gen_random_uuid(),
  auction_id   uuid not null references public.auctions(id) on delete cascade,
  user_id      uuid not null references public.profiles(id) on delete cascade,
  payment_ref  text not null,
  amount       numeric(12,2) not null default 0,
  status       text not null default 'active' check (status in ('active','refunded')),
  created_at   timestamptz not null default now(),
  unique (auction_id, user_id)
);

create table public.bids (
  id            uuid primary key default gen_random_uuid(),
  lot_id        uuid not null references public.auction_lots(id) on delete cascade,
  user_id       uuid references public.profiles(id) on delete set null,
  amount        numeric(12,2) not null check (amount > 0),
  bidder_label  text not null default '',
  created_at    timestamptz not null default clock_timestamp()
);
create index bids_lot_idx on public.bids (lot_id, amount desc);

-- ---------------------------------------------------------------------
-- 5. NEGOTIATION THREADS (product offers, auction winner deals, flex quotes)
-- ---------------------------------------------------------------------
create table public.offer_threads (
  id                 uuid primary key default gen_random_uuid(),
  kind               text not null default 'product' check (kind in ('product','auction','flex')),
  product_id         uuid references public.products(id) on delete set null,
  lot_id             uuid references public.auction_lots(id) on delete set null,
  flex_item_id       uuid references public.flex_items(id) on delete set null,
  buyer_id           uuid not null references public.profiles(id) on delete cascade,
  seller_id          uuid not null references public.profiles(id) on delete cascade,  -- the other party: seller, admin (auction) or flex owner
  status             text not null default 'open' check (status in ('open','accepted','declined','expired','completed')),
  list_price         numeric(12,2),
  agreed_price       numeric(12,2),
  last_offer_amount  numeric(12,2),
  last_offer_by      uuid references public.profiles(id) on delete set null,
  expires_at         timestamptz,                    -- set when a product deal is accepted (now + 48h)
  subject_title      text not null default '',
  subject_brand      text not null default '',
  subject_image      text,
  created_at         timestamptz not null default now(),
  last_message_at    timestamptz not null default clock_timestamp()
);
create index offer_threads_buyer_idx  on public.offer_threads (buyer_id, last_message_at desc);
create index offer_threads_seller_idx on public.offer_threads (seller_id, last_message_at desc);
create unique index offer_threads_one_active_product on public.offer_threads (product_id, buyer_id)
  where kind = 'product' and status in ('open','accepted');
create unique index offer_threads_one_active_flex on public.offer_threads (flex_item_id, buyer_id)
  where kind = 'flex' and status in ('open','accepted');
create unique index offer_threads_one_per_lot on public.offer_threads (lot_id) where kind = 'auction';

create table public.offer_messages (
  id          uuid primary key default gen_random_uuid(),
  seq         bigint generated always as identity,   -- stable ordering and polling cursor
  thread_id   uuid not null references public.offer_threads(id) on delete cascade,
  sender_id   uuid references public.profiles(id) on delete set null,   -- null for system messages
  kind        text not null check (kind in ('offer','counter','text','system')),
  amount      numeric(12,2) check (amount is null or amount > 0),
  body        text not null default '' check (char_length(body) <= 2000),
  created_at  timestamptz not null default clock_timestamp()
);
create index offer_messages_thread_idx on public.offer_messages (thread_id, seq);

create table public.flex_quotes (
  id          uuid primary key default gen_random_uuid(),
  item_id     uuid not null references public.flex_items(id) on delete cascade,
  buyer_id    uuid not null references public.profiles(id) on delete cascade,
  amount      numeric(12,2) not null check (amount > 0),
  message     text not null default '' check (char_length(message) <= 1000),
  status      text not null default 'open' check (status in ('open','accepted','declined')),
  thread_id   uuid references public.offer_threads(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index flex_quotes_item_idx on public.flex_quotes (item_id, created_at desc);

create table public.flex_likes (
  user_id     uuid not null references public.profiles(id) on delete cascade,
  item_id     uuid not null references public.flex_items(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (user_id, item_id)
);

create table public.flex_follows (
  follower_id  uuid not null references public.profiles(id) on delete cascade,
  followee_id  uuid not null references public.profiles(id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (follower_id, followee_id),
  check (follower_id <> followee_id)
);
create index flex_follows_followee_idx on public.flex_follows (followee_id);

-- ---------------------------------------------------------------------
-- 6. CART AND ORDERS
-- ---------------------------------------------------------------------
create table public.cart_items (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles(id) on delete cascade,
  product_id    uuid not null references public.products(id) on delete cascade,
  qty           int not null default 1 check (qty = 1),   -- pre-owned pieces are one-of-one
  locked_price  numeric(12,2) check (locked_price is null or locked_price > 0),
  deal_id       uuid references public.offer_threads(id) on delete set null,
  created_at    timestamptz not null default now(),
  unique (user_id, product_id)
);

create table public.orders (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references public.profiles(id) on delete restrict,
  total             numeric(12,2) not null check (total >= 0),
  status            text not null default 'paid' check (status in ('paid','cancelled')),
  payment_provider  text not null default 'simulated',
  payment_ref       text not null,
  shipping          jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now()
);
create index orders_user_idx on public.orders (user_id, created_at desc);

create table public.order_items (
  id                  uuid primary key default gen_random_uuid(),
  order_id            uuid not null references public.orders(id) on delete cascade,
  product_id          uuid references public.products(id) on delete set null,
  lot_id              uuid references public.auction_lots(id) on delete set null,
  seller_id           uuid references public.profiles(id) on delete set null,   -- null = sold by the platform (auction win)
  deal_id             uuid references public.offer_threads(id) on delete set null,
  title               text not null,
  brand               text not null default '',
  image               text,
  price               numeric(12,2) not null check (price >= 0),
  fulfillment_status  text not null default 'placed' check (fulfillment_status in ('placed','shipped','delivered')),
  created_at          timestamptz not null default now()
);
create index order_items_order_idx  on public.order_items (order_id);
create index order_items_seller_idx on public.order_items (seller_id, created_at desc);

-- ---------------------------------------------------------------------
-- 7. AUDIT LOG (service role only; no policies on purpose)
-- ---------------------------------------------------------------------
create table public.audit_log (
  id          bigint generated always as identity primary key,
  actor_id    uuid references public.profiles(id) on delete set null,
  action      text not null,
  entity      text not null default '',
  entity_id   text,
  meta        jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index audit_log_created_idx on public.audit_log (created_at desc);

-- ---------------------------------------------------------------------
-- 8. TRIGGERS
-- ---------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

create trigger products_updated      before update on public.products      for each row execute function public.set_updated_at();
create trigger auctions_updated      before update on public.auctions      for each row execute function public.set_updated_at();
create trigger flex_profiles_updated before update on public.flex_profiles for each row execute function public.set_updated_at();

-- like / follower counters
-- SECURITY DEFINER: deleting an auth user cascades into these tables as role supabase_auth_admin, which has no
-- rights on public tables; the counters must run as the function owner or the delete fails.
create or replace function public.flex_like_counter()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    update public.flex_items set like_count = like_count + 1 where id = new.item_id;
  elsif tg_op = 'DELETE' then
    update public.flex_items set like_count = greatest(like_count - 1, 0) where id = old.item_id;
  end if;
  return null;
end $$;
create trigger flex_likes_counter after insert or delete on public.flex_likes
  for each row execute function public.flex_like_counter();

create or replace function public.flex_follow_counter()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    update public.flex_profiles set follower_count = follower_count + 1 where user_id = new.followee_id;
  elsif tg_op = 'DELETE' then
    update public.flex_profiles set follower_count = greatest(follower_count - 1, 0) where user_id = old.followee_id;
  end if;
  return null;
end $$;
create trigger flex_follows_counter after insert or delete on public.flex_follows
  for each row execute function public.flex_follow_counter();

-- Admin moderation of a wall is sticky: while hidden_by_admin is set, is_public is forced false.
create or replace function public.flex_profile_moderation()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.hidden_by_admin then new.is_public := false; end if;
  return new;
end $$;
create trigger flex_profiles_moderation before insert or update on public.flex_profiles
  for each row execute function public.flex_profile_moderation();

-- A new lot starts with the auction's end time. Anti-sniping later extends it per lot.
create or replace function public.lot_default_ends_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.ends_at is null then
    select a.ends_at into new.ends_at from public.auctions a where a.id = new.auction_id;
  end if;
  return new;
end $$;
create trigger auction_lots_default_ends before insert on public.auction_lots
  for each row execute function public.lot_default_ends_at();

-- While an auction is still draft/scheduled, moving its end time moves every open lot with it.
create or replace function public.auction_sync_lot_ends()
returns trigger language plpgsql set search_path = '' as $$
begin
  update public.auction_lots set ends_at = new.ends_at where auction_id = new.id and status = 'open';
  return null;
end $$;
create trigger auctions_sync_lot_ends after update of ends_at on public.auctions
  for each row
  when (old.status in ('draft','scheduled') and new.status in ('draft','scheduled') and new.ends_at is distinct from old.ends_at)
  execute function public.auction_sync_lot_ends();

-- ---------------------------------------------------------------------
-- 9. REALTIME (live bid updates for the browser)
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table public.auction_lots, public.bids;

-- ---------------------------------------------------------------------
-- 10. STORAGE: one public-read bucket. Uploads only via signed upload URLs
--     minted by the API; there are deliberately NO storage.objects policies
--     (so nobody can list or write the bucket directly).
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('images', 'images', true, 5242880, array['image/jpeg','image/png','image/webp','image/gif','image/avif'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------
-- 11. ROW LEVEL SECURITY (second safety net; the API uses the service role)
-- ---------------------------------------------------------------------
alter table public.profiles             enable row level security;
alter table public.sellers              enable row level security;
alter table public.products             enable row level security;
alter table public.wishlist_items       enable row level security;
alter table public.flex_profiles        enable row level security;
alter table public.flex_items           enable row level security;
alter table public.flex_likes           enable row level security;
alter table public.flex_follows         enable row level security;
alter table public.flex_quotes          enable row level security;
alter table public.auctions             enable row level security;
alter table public.auction_lots         enable row level security;
alter table public.auction_lot_reserves enable row level security;
alter table public.auction_passes       enable row level security;
alter table public.bids                 enable row level security;
alter table public.offer_threads        enable row level security;
alter table public.offer_messages       enable row level security;
alter table public.cart_items           enable row level security;
alter table public.orders               enable row level security;
alter table public.order_items          enable row level security;
alter table public.audit_log            enable row level security;

-- Own data
create policy profiles_select_own on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy wishlist_select_own on public.wishlist_items
  for select to authenticated using (user_id = (select auth.uid()));
create policy cart_select_own on public.cart_items
  for select to authenticated using (user_id = (select auth.uid()));
create policy orders_select_own on public.orders
  for select to authenticated using (user_id = (select auth.uid()));
create policy order_items_select on public.order_items
  for select to authenticated using (
    seller_id = (select auth.uid())
    or exists (select 1 from public.orders o where o.id = order_id and o.user_id = (select auth.uid()))
  );
create policy passes_select_own on public.auction_passes
  for select to authenticated using (user_id = (select auth.uid()));
create policy flex_likes_select_own on public.flex_likes
  for select to authenticated using (user_id = (select auth.uid()));
create policy flex_follows_select_own on public.flex_follows
  for select to authenticated using (follower_id = (select auth.uid()));

-- Threads: only the two participants
create policy threads_select_participant on public.offer_threads
  for select to authenticated using (buyer_id = (select auth.uid()) or seller_id = (select auth.uid()));
create policy messages_select_participant on public.offer_messages
  for select to authenticated using (
    exists (select 1 from public.offer_threads t
            where t.id = thread_id and (t.buyer_id = (select auth.uid()) or t.seller_id = (select auth.uid())))
  );
create policy flex_quotes_select on public.flex_quotes
  for select to authenticated using (
    buyer_id = (select auth.uid())
    or exists (select 1 from public.flex_items i where i.id = item_id and i.owner_id = (select auth.uid()))
  );

-- Public catalogue
create policy sellers_select_public on public.sellers
  for select to anon, authenticated using (status = 'approved' or user_id = (select auth.uid()));
create policy products_select_public on public.products
  for select to anon, authenticated using (
    seller_id = (select auth.uid())
    or (status = 'live' and not is_hidden
        and exists (select 1 from public.sellers s where s.user_id = seller_id and s.status = 'approved'))
  );
create policy auctions_select_public on public.auctions
  for select to anon, authenticated using (status <> 'draft');
create policy lots_select_public on public.auction_lots
  for select to anon, authenticated using (
    exists (select 1 from public.auctions a where a.id = auction_id and a.status <> 'draft')
  );
create policy bids_select_public on public.bids
  for select to anon, authenticated using (
    exists (select 1 from public.auction_lots l join public.auctions a on a.id = l.auction_id
            where l.id = lot_id and a.status <> 'draft')
  );
create policy flex_profiles_select_public on public.flex_profiles
  for select to anon, authenticated using (is_public or user_id = (select auth.uid()));
create policy flex_items_select_public on public.flex_items
  for select to anon, authenticated using (
    owner_id = (select auth.uid())
    or (visibility = 'public' and status = 'active'
        and exists (select 1 from public.flex_profiles p where p.user_id = owner_id and p.is_public))
  );
-- auction_lot_reserves and audit_log: RLS on, NO policies => unreadable by anon/authenticated.

-- ---------------------------------------------------------------------
-- 12. PRIVILEGES: browsers get read-only access to what the policies allow
-- ---------------------------------------------------------------------
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

grant select on public.products, public.auctions, public.flex_profiles, public.flex_items to anon, authenticated;
-- Live auction rows reach browsers through Realtime. PRIVACY: the identity columns (auction_lots.current_bidder_id,
-- auction_lots.winner_id, bids.user_id) are deliberately NOT granted: anyone could otherwise map the public
-- "Bidder XXXXX" pseudonyms to real accounts (for example through a public Flex Wall).
grant select (id, auction_id, product_id, position, title, brand, description, images_json, starting_bid, min_increment,
              current_bid, current_bidder_label, bid_count, reserve_met, ends_at, status, final_price, created_at)
  on public.auction_lots to anon, authenticated;
grant select (id, lot_id, amount, bidder_label, created_at) on public.bids to anon, authenticated;
-- sellers: public columns only (payout_info stays private even for the owner via the browser)
grant select (user_id, slug, store_name, city, bio, initials, since, rating, reviews_count, verified, status, created_at)
  on public.sellers to anon, authenticated;
grant select on public.profiles, public.wishlist_items, public.cart_items, public.orders, public.order_items,
                public.auction_passes, public.flex_likes, public.flex_follows, public.flex_quotes,
                public.offer_threads, public.offer_messages to authenticated;

-- The API connects with the service role (secret key): it bypasses RLS but still needs table privileges.
-- (Applied as migration 004 after the first run showed the role had none of SELECT/INSERT/UPDATE/DELETE.)
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables    to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
