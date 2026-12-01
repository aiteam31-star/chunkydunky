// Local server: `npm run dev` -> http://localhost:3000
// Serves the plain HTML/CSS/JS site exactly like Vercel does (root files, /assets, /admin, /seller, /flex,
// /shared) plus the API under /api. Only an allowlist of files is served: the repo root also holds .env,
// package.json and server code, which must never be reachable from the browser.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import app from './app.js';
import { config, requireServerEnv } from './lib/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Root-level browser files (html/js/css/images). Dotfiles (.env), package*.json, vercel.json etc. never match.
const ROOT_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:html|js|css|ico|svg|png|jpg|webp|txt)$/;

const site = express();
site.disable('x-powered-by');
site.use(app); // /api/*

const staticOpts = { dotfiles: 'ignore', index: 'index.html', fallthrough: true };
for (const dir of ['assets', 'vendor', 'shared', 'admin', 'seller', 'flex']) {
  site.use(`/${dir}`, express.static(path.join(ROOT, dir), staticOpts));
}
site.get('/', (_req, res) => res.sendFile(path.join(ROOT, 'index.html')));
site.get('/:file', (req, res, next) => (ROOT_FILE.test(req.params.file) ? res.sendFile(path.join(ROOT, req.params.file), (err) => err && next()) : next()));
site.use((_req, res) => res.status(404).type('text/plain').send('Not found'));

const port = Number(process.env.PORT) || 3000;
site.listen(port, () => {
  const missing = requireServerEnv();
  console.log(`\n  Chunky Dunky running at http://localhost:${port}`);
  console.log(`  Supabase project: ${config.supabaseUrl || '(SUPABASE_URL missing)'}`);
  console.log(missing.length
    ? `  !! Missing in .env: ${missing.join(', ')}  (the API will answer 500 until it is set)\n`
    : '  Environment OK (secret key loaded, value not shown)\n');
});
