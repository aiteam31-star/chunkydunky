// QA-E2E shared helpers (tag QAE). Imported by run.js and every flow in tests/e2e/flows/.
// Never edits application code. All throwaway data starts with TEST_PREFIX ("ZZ TEST QAE:") and is removed by cleanup().
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.TEST_TAG = 'QAE';
export const PORT = Number(process.env.E2E_PORT || 3300);
export const BASE = process.env.E2E_BASE || `http://localhost:${PORT}`;
process.env.API_BASE = BASE;

export const SHOTS = '/private/tmp/claude-501/-Users-mohan-Downloads-ChunkyDunky-2/b380cc48-b5dc-46d5-8484-4b74115735d2/scratchpad/QAE';
fs.mkdirSync(SHOTS, { recursive: true });

const tools = await import('../../server/db/dev-tools.js');
export const { TEST_PREFIX, ACCOUNTS, SEED, DEMO_PASSWORD, login, call, testProduct, testUser, cleanup, userId } = tools;
export { admin as sb } from '../../server/lib/supabase.js';
import { admin as sbAdmin } from '../../server/lib/supabase.js';
export const db = () => sbAdmin();

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const rnd = () => crypto.randomBytes(3).toString('hex');
export const url = (p = '/') => BASE + p;
export const store = (hash = '#/') => `${BASE}/?nointro${hash}`;

/** @returns a minimal valid PNG buffer (solid colour) so uploads need no fixture file */
export function pngBuffer() {
  // 8x8 red PNG
  return Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP8z8DwnwEJMOEQBwAHFgGDK5cpHgAAAABJRU5ErkJggg==', 'base64');
}

// ------------------------------------------------------------------------------------------------ results
export const results = { pass: 0, fail: 0, lines: [], failures: [] };
let currentFlow = '';
export const setFlow = (n) => { currentFlow = n; };
export function check(name, cond, detail = '') {
  const ok = !!cond;
  const line = `${ok ? 'PASS' : 'FAIL'} [${currentFlow}] ${name}${!ok && detail ? '  -> ' + String(detail).slice(0, 400) : ''}`;
  console.log(line);
  results.lines.push(line);
  if (ok) results.pass++; else { results.fail++; results.failures.push(line); }
  return ok;
}
/** wrap a step: a thrown error becomes ONE failing assertion and the flow continues */
export async function step(name, fn) {
  try { await fn(); } catch (e) { check(name, false, 'threw: ' + (e && e.message ? e.message.split('\n')[0] : e)); }
}

// ------------------------------------------------------------------------------------------------ actors (one browser context each)
const isOwnHost = (u) => { try { const h = new URL(u).hostname; return h === 'localhost' || h === '127.0.0.1' || /supabase\.co$/.test(h); } catch { return false; } };

/** Create a browser context + page that records console errors, page errors and bad responses.
 *  actor.allow(pattern, status?) whitelists an expected failing response (e.g. the declined card). */
export async function actor(browser, label, { width = 1280, height = 900, mobile = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, ...(mobile ? { isMobile: true, hasTouch: true } : {}), locale: 'en-IN' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  const a = { label, ctx, page, problems: [], allowed: [], log: [] };
  a.allow = (re, status) => { a.allowed.push({ re, status }); };
  const isAllowed = (u, status) => a.allowed.some((x) => x.re.test(u) && (x.status == null || x.status === status));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/^Failed to load resource/.test(t)) return;             // covered by the response listener (with the URL)
    const loc = m.location() && m.location().url;
    if (loc && !isOwnHost(loc)) return;
    if (a.allowedConsole && a.allowedConsole.some((re) => re.test(t))) return;
    a.problems.push(`console.error: ${t.slice(0, 300)}`);
  });
  page.on('pageerror', (e) => a.problems.push(`pageerror: ${String(e && e.message).slice(0, 300)}`));
  page.on('response', (r) => {
    const u = r.url(), s = r.status();
    if (!isOwnHost(u) || s < 400) return;
    if (isAllowed(u, s)) return;
    a.problems.push(`HTTP ${s} ${r.request().method()} ${u.replace(BASE, '').slice(0, 160)}`);
  });
  page.on('requestfailed', (r) => {
    const u = r.url();
    if (!isOwnHost(u)) return;
    const f = (r.failure() && r.failure().errorText) || '';
    if (/ERR_ABORTED|NS_BINDING_ABORTED/.test(f)) return;
    if (isAllowed(u, 0)) return;
    if (/\/realtime\//.test(u)) return;
    a.problems.push(`requestfailed ${r.method()} ${u.replace(BASE, '').slice(0, 160)} ${f}`);
  });
  a.expectProblems = (re) => { const hit = a.problems.filter((p) => re.test(p)); a.problems = a.problems.filter((p) => !re.test(p)); return hit; };
  a.assertClean = (what = '') => {
    check(`no unexpected console/page/network errors${what ? ' (' + what + ')' : ''} [${label}]`, a.problems.length === 0, a.problems.slice(0, 5).join(' | '));
    a.problems = [];
  };
  a.close = async () => { try { await ctx.close(); } catch { /* ignore */ } };
  return a;
}

/** Screenshot at 1280x900 and 375x812 into SHOTS. The page's own viewport is restored afterwards. */
export async function shot(a, name, { keepScroll = false, focus = null } = {}) {
  const page = a.page;
  const vp = page.viewportSize() || { width: 1280, height: 900 };
  try {
    if (!keepScroll) await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    const refocus = async () => { if (focus) await page.evaluate((s) => { const e = document.querySelector(s); if (e) e.scrollIntoView({ block: 'start', behavior: 'instant' }); }, focus).catch(() => {}); };
    await page.setViewportSize({ width: 1280, height: 900 }); await sleep(350); await refocus(); await sleep(200);
    await page.screenshot({ path: path.join(SHOTS, `${name}-1280.png`), fullPage: false });
    await page.setViewportSize({ width: 375, height: 812 }); await sleep(450); await refocus(); await sleep(250);
    await page.screenshot({ path: path.join(SHOTS, `${name}-375.png`), fullPage: false });
  } catch { /* a closed page must not fail the flow */ }
  try { await page.setViewportSize(vp); } catch { /* ignore */ }
}
/** no horizontal overflow at the CURRENT viewport */
export async function overflow(page) {
  return page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, bw: document.body.scrollWidth }));
}

// ------------------------------------------------------------------------------------------------ UI helpers (storefront)
/** Open the storefront sign-in modal (profile menu -> Sign in) and sign in through the real form. */
export async function uiSignIn(a, email, password = DEMO_PASSWORD, { hash = '#/' } = {}) {
  const page = a.page;
  await page.goto(store(hash));
  await page.waitForSelector('#profileBtn');
  await page.waitForFunction(() => window.BNL && window.BNL.ready, null, { timeout: 20000 });
  await page.click('#profileBtn');
  await page.click('#profilePop >> text=Sign in');
  await page.waitForSelector('#authForm');
  await sleep(1100);                                                   // the modal moves focus to its first field a moment after it opens
  await page.fill('#authEmail', email);
  await page.fill('#authPass', password);
  await page.click('#authSubmit');
  await page.waitForSelector('#authForm', { state: 'hidden', timeout: 25000 });
  await page.waitForFunction(() => window.BNL && window.BNL.auth && window.BNL.auth.me, null, { timeout: 20000 });
}
export async function uiSignOut(a) {
  const page = a.page;
  await page.click('#profileBtn');
  await page.click('#profilePop >> text=Sign out');
  await page.waitForFunction(() => !(window.BNL.auth && window.BNL.auth.me), null, { timeout: 15000 });
}
/** Sign in on a dashboard page (/seller/, /admin/): they show their own sign-in gate. Returns true when a form was used. */
export async function dashSignIn(a, which, email, password = DEMO_PASSWORD) {
  const page = a.page;
  await page.goto(`${BASE}/${which}/`);
  await page.waitForFunction(() => document.querySelector('#app') && document.querySelector('#app').innerText.trim().length > 0, null, { timeout: 20000 });
  const emailSel = 'input[type=email], input[name=email], #email, #lg-email';
  if (await page.locator(emailSel).first().isVisible().catch(() => false)) {
    await page.locator(emailSel).first().fill(email);
    await page.locator('input[type=password]').first().fill(password);
    await page.locator('form button[type=submit], form button.btn-primary').first().click();
    await page.waitForFunction(() => !document.querySelector('input[type=password]'), null, { timeout: 20000 });
    return true;
  }
  return false;
}
export const money = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
export async function bodyText(page) { return page.evaluate(() => document.body.innerText); }

// ------------------------------------------------------------------------------------------------ misc api helpers (setup only)
export async function apiAs(email, password = DEMO_PASSWORD) { return login(email, password); }
export async function waitFor(fn, { timeout = 20000, every = 300, what = 'condition' } = {}) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < timeout) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(every); }
  throw new Error(`timeout waiting for ${what}`);
}
