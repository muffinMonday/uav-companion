// Marker photo journal and the build: the feature exists ONLY in a build made with VITE_MARKER_PHOTOS=1, which is not an approved production flag, so deploy:live cannot ship it and a normal
// build (flag off) contains none of its code, strings, stylesheet or backend calls. Real Vite builds into temp folders (as tripfunds-build-unit does).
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
const files = { '.env.development.local': fileOf(PUBLIC) };

ok(!('VITE_MARKER_PHOTOS' in PRODUCTION_FLAGS) && !ALLOWED_VITE.has('VITE_MARKER_PHOTOS'), 'VITE_MARKER_PHOTOS is NOT an approved production flag');
{ const r = resolveDeployEnv({ processEnv: { VITE_MARKER_PHOTOS: '1' }, files }); ok(r.errors.length > 0 && /VITE_MARKER_PHOTOS/.test(r.errors.join(' ')), 'deploy:live aborts when the shell sets VITE_MARKER_PHOTOS'); }
{ const r = resolveDeployEnv({ processEnv: {}, files: { ...files, '.env.production.local': 'VITE_MARKER_PHOTOS=1' } }); ok(r.errors.length > 0 && /VITE_MARKER_PHOTOS/.test(r.errors.join(' ')), 'deploy:live aborts when an env file sets it'); }
const prod = resolveDeployEnv({ processEnv: {}, files });
ok(prod.errors.length === 0 && !('VITE_MARKER_PHOTOS' in prod.env), 'a normal deploy:live environment does not carry it');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-build-'));
const { build } = await import(pathToFileURL(path.join(ROOT, 'node_modules/vite/dist/node/index.js')).href);
const saved = { ...process.env };
async function buildWith(env) {
  for (const k of Object.keys(process.env)) if (k.startsWith('VITE_')) delete process.env[k];
  Object.assign(process.env, env);
  const out = fs.mkdtempSync(path.join(tmp, 'dist-'));
  await build({ root: ROOT, configFile: path.join(ROOT, 'vite.config.js'), logLevel: 'silent', build: { outDir: out, emptyOutDir: true, copyPublicDir: false } });
  return out;
}
const allText = (dir) => { let t = ''; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|css|html)$/.test(e.name)) t += fs.readFileSync(p, 'utf8'); } }; walk(dir); return t; };
const MARKERS = ['list_marker_photos', 'marker-photo-upload', 'marker_checkin', 'Party check-ins', 'How photos and XP work', 'mp-viewer', 'markerphotos:xp'];
try {
  const off = await buildWith(prod.env);
  const offText = allText(off);
  ok(MARKERS.every((m) => !offText.includes(m)), 'the production-profile build (flag off) contains no photo journal code, string, style or backend call');
  ok(checkDist(off, prod.env).length === 0, 'and still passes the bundle check');
  ok(offText.includes('Map, Trips, Explore and Profile are along the bottom') && offText.includes('Enable Trip Funds'), 'the approved flags are intact in that build');
  const on = await buildWith({ ...prod.env, VITE_MARKER_PHOTOS: '1' });
  const onText = allText(on);
  ok(MARKERS.every((m) => onText.includes(m)), 'a build made with VITE_MARKER_PHOTOS=1 contains the photo journal');
  ok(fs.readdirSync(on, { recursive: true }).some((f) => /\.css$/.test(String(f))) && /\.mp-viewer/.test(onText), 'including its stylesheet');
  ok(!/service_role|SERVICE_ROLE|MARKER_PHOTO_CLEANUP_SECRET/.test(onText), 'and no service-role key name or cleanup secret name appears in the client bundle');
} finally {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
