// QA-E2E entry.  npm run test:e2e   |   node --env-file=.env tests/e2e/run.js [flow-prefix ...]   e.g.  ... run.js 03-negotiate 06
// Starts the REAL dev server (node --env-file=.env server/dev.js) on port 3300, waits for /api/health, runs every flow in
// headless Google Chrome (playwright-core), prints one PASS/FAIL line per assertion and a final RESULT line, ALWAYS stops the
// server + browsers and cleans up the QAE throwaway data, and exits non-zero on any failure.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const lib = await import('./lib.js');
const { PORT, BASE, check, setFlow, results, sleep, cleanup } = lib;
const { browser: launch } = await import('../../server/db/dev-tools.js');

const filters = process.argv.slice(2).filter((x) => !x.startsWith('-'));
let reuse = process.argv.includes('--reuse') || process.env.E2E_REUSE === '1';   // a server that is already healthy on the port is reused (and never stopped)
const files = fs.readdirSync(path.join(HERE, 'flows')).filter((f) => f.endsWith('.js')).sort()
  .filter((f) => !filters.length || filters.some((x) => f.startsWith(x) || f.replace(/\.js$/, '') === x));

let server = null, browser = null, stopping = false;
async function stopAll() {
  if (stopping) return; stopping = true;
  try { if (browser) await Promise.race([browser.close(), sleep(8000)]); } catch { /* ignore */ }
  if (server && !server.killed) {
    server.kill('SIGTERM');
    await Promise.race([new Promise((r) => server.once('exit', r)), sleep(4000)]);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await stopAll(); try { await cleanup(); } catch { /* ignore */ } process.exit(130); });

async function health() { try { const r = await fetch(BASE + '/api/health'); return r.ok ? await r.json() : null; } catch { return null; } }

let exitCode = 0;
const t0 = Date.now();
try {
  if (!reuse && (await health())) { reuse = true; console.log(`(a healthy server is already running on port ${PORT}: reusing it, it will not be stopped)`); }
  if (!reuse) {
    server = spawn(process.execPath, ['--env-file=.env', 'server/dev.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stdout.on('data', () => {}); server.stderr.on('data', (d) => { const s = String(d); if (/error/i.test(s)) process.stderr.write('[server] ' + s.slice(0, 300)); });
    server.on('exit', (c) => { if (!stopping) console.error('server exited early', c); });
  }
  let h = null;
  for (let i = 0; i < 60 && !h; i++) { h = await health(); if (!h) await sleep(500); }
  setFlow('setup');
  check('dev server answers /api/health with configured:true', h && h.ok && h.configured === true, JSON.stringify(h));
  if (!h) throw new Error('server did not start');

  const pre = await cleanup().catch((e) => ({ error: e.message }));
  console.log('pre-clean', JSON.stringify(pre));
  browser = await launch();
  console.log(`Running ${files.length} flow(s): ${files.map((f) => f.replace(/\.js$/, '')).join(', ')}`);
  for (const f of files) {
    const name = f.replace(/\.js$/, '');
    setFlow(name);
    console.log(`\n=== ${name} ===`);
    const t1 = Date.now();
    try {
      const mod = await import(pathToFileURL(path.join(HERE, 'flows', f)).href);
      await Promise.race([
        mod.default({ browser, lib }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('flow timed out after 6 minutes')), 6 * 60 * 1000)),
      ]);
    } catch (e) {
      check('flow ran to completion', false, 'threw: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' / ') : e));
    }
    try { const c = await cleanup(); console.log(`(cleanup after ${name}: ${JSON.stringify(c)}; ${((Date.now() - t1) / 1000).toFixed(0)}s)`); } catch (e) { console.log('cleanup error', e.message); }
  }
} catch (e) {
  setFlow('run');
  check('harness', false, e && e.message);
} finally {
  await stopAll();
  try { await cleanup(); } catch { /* ignore */ }
}
console.log(`\nFAILED ASSERTIONS (${results.fail}):`);
results.failures.forEach((l) => console.log('  ' + l));
console.log(`\nRESULT: ${results.fail === 0 ? 'PASS' : 'FAIL'}  passed=${results.pass} failed=${results.fail}  time=${((Date.now() - t0) / 1000).toFixed(0)}s`);
process.exit(results.fail === 0 && results.pass > 0 ? 0 : 1);
