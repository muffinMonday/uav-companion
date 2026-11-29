// Trip Funds and the build: the feature exists only in a build made with VITE_TRIP_FUNDS=1, and the production deployment path (deploy:live) applies and checks it.
// Real Vite builds into temp folders (as deploy-config-unit does).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './lib.mjs';
import { PRODUCTION_FLAGS, ALLOWED_VITE, FLAG_MARKERS, FLAG_PAGES, resolveDeployEnv, checkDist } from '../scripts/deploy-config.js';
let failed = 0;
const ok = (c, m) => { if (!c) failed++; console.log((c ? 'PASS' : 'FAIL') + '  ' + m); };

const PUBLIC = { VITE_SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_' + 'a'.repeat(30), VITE_CARTO_API_KEY: 'carto-' + 'b'.repeat(20) };
const fileOf = (v) => Object.entries(v).map(([k, x]) => `${k}=${x}`).join('\n');
const files = { '.env.development.local': fileOf(PUBLIC) };

// the production configuration carries the flag (approved for rollout 2026-11-29)
ok(PRODUCTION_FLAGS.VITE_TRIP_FUNDS === '1' && ALLOWED_VITE.has('VITE_TRIP_FUNDS') && !!FLAG_MARKERS.VITE_TRIP_FUNDS && FLAG_PAGES.VITE_TRIP_FUNDS.includes('trip-funds/index.html'), 'VITE_TRIP_FUNDS is an approved production flag with a bundle marker and a page check');
{ const r = resolveDeployEnv({ processEnv: { VITE_TRIP_FUNDS: '0' }, files }); ok(r.errors.length > 0 && /VITE_TRIP_FUNDS/.test(r.errors.join(' ')), 'deploy:live aborts when the shell tries to switch Trip Funds off'); }
const prod = resolveDeployEnv({ processEnv: {}, files });
ok(prod.errors.length === 0 && prod.env.VITE_TRIP_FUNDS === '1', 'a normal deploy:live environment applies the flag by itself');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-build-'));
const { build } = await import(pathToFileURL(path.join(ROOT, 'node_modules/vite/dist/node/index.js')).href);
const saved = { ...process.env };
async function buildWith(env) {
  for (const k of Object.keys(process.env)) if (k.startsWith('VITE_')) delete process.env[k];
  Object.assign(process.env, env);
  const out = fs.mkdtempSync(path.join(tmp, 'dist-'));
  await build({ root: ROOT, configFile: path.join(ROOT, 'vite.config.js'), logLevel: 'silent', build: { outDir: out, emptyOutDir: true, copyPublicDir: false } });
  return out;
}
const allText = (dir) => { let t = ''; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|css|html)$/.test(e.name)) t += fs.readFileSync(p, 'utf8') + '\n'; } }; walk(dir); return t; };
const MARKERS = ['Enable Trip Funds', 'tf-party', 'create_fund_request', 'record_trip_fund_expense'];
try {
  const on = await buildWith(prod.env);
  const onText = allText(on);
  ok(fs.existsSync(path.join(on, 'trip-funds/index.html')) && MARKERS.every((m) => onText.includes(m)), 'the production-profile build contains the Trip Funds page, the Party section and its database calls');
  ok(checkDist(on, prod.env).length === 0, 'and it passes the bundle check');
  ok(onText.includes('Map, Trips, Explore and Profile are along the bottom'), 'the other approved flags are intact in that build (new shell present)');
  const page = fs.readFileSync(path.join(on, 'trip-funds/index.html'), 'utf8');
  ok(/noindex/.test(page) && /dataset\.theme/.test(page), 'the page is not indexed and sets the theme before first paint');
  // a build made without the flag (a plain `npm run build`, or a mistaken deploy) has none of it and is refused by the dist check
  const without = { ...prod.env }; delete without.VITE_TRIP_FUNDS;
  const off = await buildWith(without);
  const offText = allText(off);
  ok(!fs.existsSync(path.join(off, 'trip-funds')) && MARKERS.every((m) => !offText.includes(m)), 'without the flag the build has no Trip Funds page, no Party section code and no database calls');
  const problems = checkDist(off, without);
  ok(problems.some((x) => /VITE_TRIP_FUNDS/.test(x)), 'and the dist check refuses it: ' + problems.filter((x) => /VITE_TRIP_FUNDS/.test(x)).join(' | '));
} finally {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
