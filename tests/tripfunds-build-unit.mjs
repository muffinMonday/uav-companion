// Trip Funds and the build: the feature exists only in a build made with VITE_TRIP_FUNDS=1, and the production deployment path cannot ship it by accident.
// Real Vite builds into temp folders (as deploy-config-unit does). The production configuration (scripts/deploy-config.js) must not know the flag until the owner approves the rollout.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './lib.mjs';
import { PRODUCTION_FLAGS, ALLOWED_VITE, resolveDeployEnv, checkDist } from '../scripts/deploy-config.js';
let failed = 0;
const ok = (c, m) => { if (!c) failed++; console.log((c ? 'PASS' : 'FAIL') + '  ' + m); };

const PUBLIC = { VITE_SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_' + 'a'.repeat(30), VITE_CARTO_API_KEY: 'carto-' + 'b'.repeat(20) };
const fileOf = (v) => Object.entries(v).map(([k, x]) => `${k}=${x}`).join('\n');

// the production configuration is closed to the flag
ok(!('VITE_TRIP_FUNDS' in PRODUCTION_FLAGS) && !ALLOWED_VITE.has('VITE_TRIP_FUNDS'), 'VITE_TRIP_FUNDS is not an approved production flag or an allowed variable');
for (const [where, shell, files] of [['the shell', { VITE_TRIP_FUNDS: '1' }, { '.env.development.local': fileOf(PUBLIC) }], ['.env.production.local', {}, { '.env.production.local': fileOf({ ...PUBLIC, VITE_TRIP_FUNDS: '1' }) }]]) {
  const r = resolveDeployEnv({ processEnv: shell, files });
  ok(r.errors.length > 0 && /VITE_TRIP_FUNDS/.test(r.errors.join('\n')), `deploy:live aborts when VITE_TRIP_FUNDS=1 is set in ${where}`);
}
const clean = resolveDeployEnv({ processEnv: {}, files: { '.env.development.local': fileOf(PUBLIC) } });
ok(clean.errors.length === 0 && !('VITE_TRIP_FUNDS' in clean.env), 'a normal deploy:live environment is valid and carries no Trip Funds flag');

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
const MARKERS = ['Enable Trip Funds', 'tf-party', 'data-trip-funds', 'create_fund_request', 'record_trip_fund_expense'];
try {
  const prod = resolveDeployEnv({ processEnv: {}, files: { '.env.development.local': fileOf(PUBLIC) } });
  const off = await buildWith(prod.env);
  const offText = allText(off);
  ok(!fs.existsSync(path.join(off, 'trip-funds')) && MARKERS.every((m) => !offText.includes(m)), 'the production-profile build has no Trip Funds page, no Party section code and no Trip Funds database calls');
  ok(checkDist(off, prod.env).length === 0, 'and it passes the bundle check');
  ok(offText.includes('Map, Trips, Explore and Profile are along the bottom'), 'the approved flags are intact in that build (new shell present)');
  const on = await buildWith({ ...prod.env, VITE_TRIP_FUNDS: '1' });
  const onText = allText(on);
  ok(fs.existsSync(path.join(on, 'trip-funds/index.html')) && onText.includes('Enable Trip Funds') && onText.includes('record_trip_fund_expense'), 'with VITE_TRIP_FUNDS=1 the page and the Party section are built');
  ok(!checkDist(on, { ...prod.env, VITE_TRIP_FUNDS: '1' }).some((p) => /TRIP_FUNDS/.test(p)), 'the dist check has no opinion about the flag yet (rollout step: add it to deploy-config.js, see the backlog)');
  const page = fs.readFileSync(path.join(on, 'trip-funds/index.html'), 'utf8');
  ok(/noindex/.test(page) && /dataset.theme/.test(page), 'the page is not indexed and sets the theme before first paint');
} finally {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
