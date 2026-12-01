// Marker photo journal and the build: the feature exists ONLY in a build made with VITE_MARKER_PHOTOS=1, which is an approved production flag since 2026-12-01 (deploy:live applies it, deploy-config checks the bundle for it);
// a build made WITHOUT it (the flag removed from the environment) contains none of its code, strings, stylesheet or backend calls, so the flag still controls the code. Real Vite builds into temp folders (as tripfunds-build-unit does).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './lib.mjs';
import { PRODUCTION_FLAGS, ALLOWED_VITE, FLAG_MARKERS, resolveDeployEnv, checkDist } from '../scripts/deploy-config.js';
let failed = 0;
const ok = (c, m) => { if (!c) failed++; console.log((c ? 'PASS' : 'FAIL') + '  ' + m); };
const PUBLIC = { VITE_SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_' + 'a'.repeat(30), VITE_CARTO_API_KEY: 'carto-' + 'b'.repeat(20) };
const fileOf = (v) => Object.entries(v).map(([k, x]) => `${k}=${x}`).join('\n');
const files = { '.env.development.local': fileOf(PUBLIC) };

ok(PRODUCTION_FLAGS.VITE_MARKER_PHOTOS === '1' && ALLOWED_VITE.has('VITE_MARKER_PHOTOS') && FLAG_MARKERS.VITE_MARKER_PHOTOS === 'How photos and XP work', 'VITE_MARKER_PHOTOS is an approved production flag with its bundle marker');
{ const r = resolveDeployEnv({ processEnv: { VITE_MARKER_PHOTOS: '1' }, files }); ok(r.errors.length === 0, 'deploy:live accepts the approved value 1 in the shell'); }
{ const r = resolveDeployEnv({ processEnv: { VITE_MARKER_PHOTOS: '0' }, files }); ok(r.errors.length > 0 && /VITE_MARKER_PHOTOS/.test(r.errors.join(' ')), 'deploy:live aborts when the shell sets VITE_MARKER_PHOTOS to a different value'); }
const prod = resolveDeployEnv({ processEnv: {}, files });
ok(prod.errors.length === 0 && prod.env.VITE_MARKER_PHOTOS === '1', 'a normal deploy:live environment carries it');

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
  const { VITE_MARKER_PHOTOS: _drop, ...offEnv } = prod.env;
  const off = await buildWith(offEnv);
  const offText = allText(off);
  ok(MARKERS.every((m) => !offText.includes(m)), 'a build without the flag contains no photo journal code, string, style or backend call');
  ok(checkDist(off, prod.env).some((e) => /VITE_MARKER_PHOTOS/.test(e)), 'and the bundle check refuses it as a production build, because the approved flag is missing from it');
  ok(offText.includes('Map, Trips, Explore and Profile are along the bottom') && offText.includes('Enable Trip Funds'), 'the approved flags are intact in that build');
  const on = await buildWith(prod.env);
  const onText = allText(on);
  ok(MARKERS.every((m) => onText.includes(m)), 'the production build (flag on) contains the photo journal');
  ok(checkDist(on, prod.env).length === 0, 'and passes the bundle check');
  ok(fs.readdirSync(on, { recursive: true }).some((f) => /\.css$/.test(String(f))) && /\.mp-viewer/.test(onText), 'including its stylesheet');
  ok(!/service_role|SERVICE_ROLE|MARKER_PHOTO_CLEANUP_SECRET/.test(onText), 'and no service-role key name or cleanup secret name appears in the client bundle');
} finally {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
