// Marker photos, client optimization in a REAL browser (Chromium canvas): longest edge <= 1600 px, aspect ratio kept, <= 300 000 bytes, JPEG output, EXIF/GPS/ICC removed,
// EXIF orientation applied, PNG/WebP accepted, HEIC fallback message, hard-to-compress noise refused or reduced within the quality/dimension floors, tiny photos refused.
// Loads src/markerphotos/image.js into a blank page (no app, no network, no Supabase). Emulated desktop Chromium only: no real phone, no real HEIC decoder.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { inspectJpeg } from '../supabase/functions/_shared/area-photo.js';
import { MARKER_LIMITS } from '../supabase/functions/_shared/marker-photo-handlers.js';
const { chromium } = createRequire(import.meta.url)('playwright-core');
import { CHANNEL } from './lib.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const src = fs.readFileSync(new URL('../src/markerphotos/image.js', import.meta.url), 'utf8').replace(/^export /gm, '');
const browser = await chromium.launch({ channel: CHANNEL, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setContent('<!doctype html><title>t</title>');
await page.evaluate(`window.MP = (() => { ${src}\n return { prepareMarkerPhoto, fitSize, searchEncode, checkFile, stripJpegMetadata, MARKER_PHOTO }; })()`);
// test-image factory, in the page: kinds 'photo' (smooth, compresses well), 'noise' (incompressible), 'png-alpha', 'webp'; exifOrientation / gps inject APP1 segments into a JPEG
await page.evaluate(`window.make = async (kind, w, h, o = {}) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d');
  if (kind === 'noise') { const d = x.createImageData(w, h); for (let i = 0; i < d.data.length; i += 4) { d.data[i] = Math.random() * 255; d.data[i + 1] = Math.random() * 255; d.data[i + 2] = Math.random() * 255; d.data[i + 3] = 255; } x.putImageData(d, 0, 0); }
  else { const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#1e6'); g.addColorStop(0.5, '#38f'); g.addColorStop(1, '#f84'); x.fillStyle = g; x.fillRect(0, 0, w, h); x.fillStyle = 'rgba(0,0,0,.4)'; for (let i = 0; i < 40; i++) x.fillRect((i * 97) % w, (i * 53) % h, w / 9, h / 11); if (kind === 'png-alpha') { x.clearRect(0, 0, w / 4, h / 4); } }
  const type = kind === 'png-alpha' ? 'image/png' : kind === 'webp' ? 'image/webp' : 'image/jpeg';
  let blob = await new Promise((r) => c.toBlob(r, type, 0.95));
  if (type === 'image/jpeg' && (o.orientation || o.gps)) {
    const b = new Uint8Array(await blob.arrayBuffer()); const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x4D, 0x4D, 0, 42, 0, 0, 0, 8, 0, o.gps ? 2 : 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o.orientation || 1, 0, 0, ...(o.gps ? [0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 0x2A] : []), 0, 0, 0, 0];
    const seg = [0xFF, 0xE1, (exif.length + 2) >> 8, (exif.length + 2) & 255, ...exif, ...[...new TextEncoder().encode('GPSLatitude')]];
    seg[2] = (seg.length - 2) >> 8; seg[3] = (seg.length - 2) & 255;
    const out = new Uint8Array(b.length + seg.length); out.set(b.subarray(0, 2)); out.set(seg, 2); out.set(b.subarray(2), 2 + seg.length); blob = new Blob([out], { type });
  }
  return new File([blob], o.name || 'p', { type: o.type || type });
};
window.run = async (kind, w, h, o) => {
  const f = await window.make(kind, w, h, o); const r = await window.MP.prepareMarkerPhoto(f);
  if (!r.ok) return { ok: false, code: r.code, message: r.message, orig: f.size };
  const bytes = new Uint8Array(await r.blob.arrayBuffer()); const bmp = await createImageBitmap(r.blob);
  const head = Array.from(bytes.slice(0, 3)); const text = new TextDecoder('latin1').decode(bytes);
  return { ok: true, w: r.width, h: r.height, actualW: bmp.width, actualH: bmp.height, bytes: r.bytes, size: r.blob.size, type: r.blob.type, quality: r.quality, head, hasExif: text.includes('Exif'), hasGps: text.includes('GPS'), hasIcc: text.includes('ICC_PROFILE'), hasXmp: text.includes('xmpmeta'), orig: f.size, b64: await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(r.blob); }) };
};`);
const run = (...a) => page.evaluate((x) => window.run(...x), a);

const rr = await run('photo', 4000, 3000);
ok(rr.ok && rr.w === 1600 && rr.h === 1200 && rr.actualW === 1600 && rr.actualH === 1200, `a 4000x3000 photo becomes 1600x1200 (4:3 kept): ${rr.w}x${rr.h}, ${rr.bytes} bytes`);
ok(rr.ok && rr.size <= 300000 && rr.type === 'image/jpeg' && rr.head.join() === '255,216,255', 'the output is a JPEG of at most 300 000 bytes');
for (const [name, res] of [['4000x3000 photo', rr], ['rotated GPS photo', null]]) if (res) { const seen = inspectJpeg(Uint8Array.from(Buffer.from(res.b64, 'base64')), MARKER_LIMITS); ok(seen.ok && !seen.stripped && seen.width === res.w && seen.height === res.h, `the server-side check accepts the browser's output unchanged (${name}: structure valid, no metadata to strip)`); }
const port = await run('photo', 3000, 4500);
ok(port.ok && Math.max(port.w, port.h) <= 1600 && Math.abs(port.w / port.h - 3000 / 4500) < 0.002 && port.h === 1600, `portrait 2:3 keeps its ratio: ${port.w}x${port.h}`);
const pano = await run('photo', 6000, 1000);
ok(pano.ok && pano.w === 1600 && Math.abs(pano.h - 267) <= 1, `a panorama 6:1 is not cropped: ${pano.w}x${pano.h}`);
const sq = await run('photo', 1000, 1000);
ok(sq.ok && sq.w === 1000 && sq.h === 1000, 'a photo already under 1600 px is not scaled up');
const small = await run('photo', 900, 600);
ok(small.ok && small.w === 900 && small.h === 600, 'no upscaling for a 900x600 photo');
ok((await run('photo', 300, 200)).code === 'small', 'a photo under 320 px on its longest side is refused');
ok((await run('photo', 4000, 12)).ok === false, 'an absurdly thin strip is refused');
const gps = await run('photo', 2400, 1600, { gps: true });
ok(gps.ok && !gps.hasExif && !gps.hasGps && !gps.hasIcc && !gps.hasXmp, 'EXIF with a GPS entry in the original is gone from the result');
const rot = await run('photo', 2400, 1600, { orientation: 6, gps: true });
ok(rot.ok && rot.h > rot.w && rot.h === 1600 && !rot.hasExif && !rot.hasGps, `EXIF orientation 6 is applied to the pixels (the result is portrait ${rot.w}x${rot.h}) and the tag is dropped`);
const pngA = await run('png-alpha', 2000, 1500);
ok(pngA.ok && pngA.type === 'image/jpeg' && pngA.w === 1600, 'a PNG with transparency becomes a JPEG (flattened on white)');
const webp = await run('webp', 2000, 1000);
ok(webp.ok && webp.type === 'image/jpeg' && webp.w === 1600 && webp.h === 800, 'WebP input is accepted');
const noise = await run('noise', 4000, 3000);
ok(noise.ok === false ? noise.code === 'too-big' : (noise.size <= 300000 && Math.max(noise.w, noise.h) >= 800 && noise.quality >= 0.45), `incompressible noise is either refused (too-big) or reduced within the floors: ${noise.ok ? noise.w + 'x' + noise.h + ' q' + noise.quality + ' ' + noise.size + ' B' : noise.code}`);
const noise2 = await run('noise', 1000, 700);
ok(noise2.ok === false ? noise2.code === 'too-big' : noise2.size <= 300000, 'noise at 1000x700 never exceeds the byte cap');
// file checks and HEIC
const heic = await page.evaluate(async () => { const f = new File([new Uint8Array(2000)], 'IMG_1.HEIC', { type: 'image/heic' }); return window.MP.prepareMarkerPhoto(f); });
ok(heic.ok === false && heic.code === 'heic' && /HEIC/.test(heic.message) && /Most compatible/.test(heic.message), 'a HEIC this browser cannot decode gets a clear, actionable message');
const gif = await page.evaluate(async () => window.MP.checkFile(new File([new Uint8Array(10)], 'a.gif', { type: 'image/gif' })));
ok(/Only JPEG, PNG and WebP/.test(gif), 'a GIF is refused up front');
const big = await page.evaluate(() => window.MP.checkFile({ size: 21 * 1024 * 1024, type: 'image/jpeg' }));
ok(/20 MB/.test(big) && (await page.evaluate(() => window.MP.checkFile({ size: 20 * 1024 * 1024, type: 'image/jpeg' }))) === null, 'originals over 20 MB are refused, 20 MB is allowed');
const corrupt = await page.evaluate(async () => window.MP.prepareMarkerPhoto(new File([new Uint8Array(5000).fill(7)], 'x.jpg', { type: 'image/jpeg' })));
ok(corrupt.ok === false && corrupt.code === 'decode', 'a corrupt file is refused with a plain message');
await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
