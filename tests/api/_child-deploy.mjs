// Child process used by deploy.test.js: behaves like a Vercel function host. It receives ONLY environment variables
// (no --env-file), imports api/index.js, serves it with a bare http.createServer and answers a few requests.
// It must exit on its own (no timers / sockets keeping the process alive).
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const mod = await import(pathToFileURL(process.argv[2]).href);
const handler = mod.default;
const out = { isFunction: typeof handler === 'function', cwd: process.cwd() };
if (!out.isFunction) { console.log('RESULT ' + JSON.stringify(out)); process.exit(0); }
const server = http.createServer(handler);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const get = async (p, headers = {}) => { const r = await fetch(base + p, { headers }); let b = null; try { b = await r.json(); } catch { /* */ } return { status: r.status, body: b }; };
out.health = await get('/api/health');
out.config = await get('/api/config');
out.products = await get('/api/products?page_size=1');
if (process.env.QA_BEARER) {
  const me = await get('/api/auth/me', { Authorization: `Bearer ${process.env.QA_BEARER}` });
  out.me = { status: me.status, email: me.body?.profile?.email, role: me.body?.profile?.role };
}
out.noAuth = await get('/api/auth/me');
server.close();
server.closeAllConnections?.();
console.log('RESULT ' + JSON.stringify(out));
