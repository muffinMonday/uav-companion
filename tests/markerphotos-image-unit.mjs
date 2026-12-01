// Marker photos: the pure rules of the client optimizer (src/markerphotos/image.js), no browser: sizes, file checks, the quality/size search, metadata stripping. The canvas part runs in tests/markerphotos-image.mjs.
import { MARKER_PHOTO, fitSize, checkFile, searchEncode, stripJpegMetadata } from '../src/markerphotos/image.js';
import { jpeg } from './lib-photo.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
ok(MARKER_PHOTO.maxBytes === 300000 && MARKER_PHOTO.maxEdge === 1600 && MARKER_PHOTO.maxOriginal === 20 * 1024 * 1024, 'the approved limits: 300 000 bytes, 1600 px, 20 MB original');
let f = fitSize(4000, 3000); ok(f.width === 1600 && f.height === 1200, 'landscape scaled to a 1600 px longest edge');
f = fitSize(3000, 4000); ok(f.width === 1200 && f.height === 1600, 'portrait scaled likewise');
f = fitSize(800, 600); ok(f.width === 800 && f.height === 600, 'never scaled up');
f = fitSize(12000, 1000); ok(f.width === 1600 && f.height === 133, 'a panorama keeps its ratio');
for (const [w, h] of [[4032, 3024], [3000, 2000], [5000, 3333], [2999, 1001]]) { const r = fitSize(w, h); ok(Math.abs(r.width / r.height - w / h) < 0.01 && Math.max(r.width, r.height) <= 1600, `ratio kept for ${w}x${h}: ${r.width}x${r.height}`); }
ok(checkFile(null) === 'Choose a photo.' && /empty/.test(checkFile({ size: 0, type: 'image/jpeg' })), 'no file, empty file');
ok(/20 MB/.test(checkFile({ size: 20 * 1024 * 1024 + 1, type: 'image/png' })) && checkFile({ size: 5000, type: 'image/webp' }) === null, 'size limit and WebP');
ok(/Only JPEG/.test(checkFile({ size: 5000, type: 'image/gif', name: 'a.gif' })) && /Only JPEG/.test(checkFile({ size: 5000, type: 'application/pdf' })), 'other types refused');
ok(checkFile({ size: 5000, type: 'image/heic', name: 'a.heic' }) === null && checkFile({ size: 5000, type: '', name: 'IMG.HEIF' }) === null, 'HEIC/HEIF is let through to decoding (the browser decides)');
// searchEncode with a fake encoder: bytes ~ area * quality-based factor
const enc = (factor) => async (w, h, q) => Math.round(w * h * (0.02 + q * factor));
let calls = 0;
let r = await searchEncode(async (w, h, q) => { calls++; return enc(0.1)(w, h, q); }, { width: 1600, height: 1200 });
ok(r && r.width === 1600 && r.bytes <= 300000 && r.quality >= 0.45, `finds a quality that fits at full size: q ${r?.quality}, ${r?.bytes} B in ${calls} encodes`);
r = await searchEncode(enc(0.001), { width: 1600, height: 1200 }); ok(r && r.quality === 0.9 && r.bytes <= 300000, 'an easy photo keeps the top quality');
r = await searchEncode(enc(0.4), { width: 1600, height: 1200 }); ok(r && r.bytes <= 300000 && r.width < 1600 && Math.abs(r.width / r.height - 4 / 3) < 0.01 && Math.max(r.width, r.height) >= 800, `a hard photo shrinks (ratio kept) before the quality floor is crossed: ${r?.width}x${r?.height} q${r?.quality}`);
ok((await searchEncode(enc(5), { width: 1600, height: 1200 })) === null, 'a photo that cannot fit even at 800 px and minimum quality is refused (null), not degraded');
ok((await searchEncode(async () => null, { width: 1600, height: 1200 })) === null, 'an encoder that cannot encode gives null');
const err = await searchEncode(async (w, h, q) => 400000 - q * 10, { width: 1600, height: 1200 }); ok(err === null, 'monotone-but-always-too-big gives null');
// stripJpegMetadata
const dirty = jpeg(800, 600, { app1: true, xmp: true, icc: true, comment: true, iptc: true });
const clean = stripJpegMetadata(dirty);
const text = Buffer.from(clean).toString('latin1');
ok(clean.length < dirty.length && !text.includes('Exif') && !text.includes('xmpmeta') && !text.includes('ICC_PROFILE') && !text.includes('hello') && !text.includes('Photoshop'), 'EXIF, XMP, ICC, IPTC and comments are removed');
ok(clean[0] === 0xFF && clean[1] === 0xD8 && clean[clean.length - 2] === 0xFF && clean[clean.length - 1] === 0xD9 && text.includes('JFIF'), 'the JPEG stays valid (SOI, JFIF header, EOI)');
const plain = jpeg(800, 600); ok(stripJpegMetadata(plain).length === plain.length, 'a JPEG without metadata is unchanged');
const junk = Uint8Array.of(1, 2, 3, 4, 5); ok(stripJpegMetadata(junk) === junk, 'not a JPEG: returned as is');
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
