// Marker photos (client side): choosing, resizing and re-encoding a photo in the browser. Rules (backlog section 5): the original (JPEG, PNG or WebP, up to 20 MB; HEIC/HEIF only where
// this browser can decode it) never leaves the device. It is decoded with its orientation applied, scaled so the longest edge is at most 1600 px (never up, aspect ratio kept),
// drawn on a canvas and re-encoded as JPEG (a canvas output carries no EXIF, GPS, device or time data) at the best quality that is at most 300 000 bytes. If that needs a quality
// below 0.45 or a longest edge below 800 px the photo is refused rather than degraded. The server checks the result again (supabase/functions/_shared/marker-photo-handlers.js).
export const MARKER_PHOTO = { maxOriginal: 20 * 1024 * 1024, maxEdge: 1600, maxBytes: 300000, minEdge: 800, minQuality: 0.45, maxQuality: 0.9, maxCaption: 120, types: ['image/jpeg', 'image/png', 'image/webp'], heic: ['image/heic', 'image/heif'] };

/** The size after scaling the longest edge down to `max` (never up); the aspect ratio is kept to within one pixel. */
export function fitSize(w, h, max = MARKER_PHOTO.maxEdge) {
  const k = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

const isHeic = (file) => MARKER_PHOTO.heic.includes(String(file?.type || '').toLowerCase()) || /\.(heic|heif)$/i.test(String(file?.name || ''));

/** Why a file cannot be used before any work is done, or null. HEIC/HEIF is not refused here: decoding decides (see prepareMarkerPhoto). */
export function checkFile(file) {
  if (!file || typeof file.size !== 'number') return 'Choose a photo.';
  if (file.size === 0) return 'That file is empty.';
  if (file.size > MARKER_PHOTO.maxOriginal) return 'That photo is larger than 20 MB. Choose a smaller one.';
  if (!MARKER_PHOTO.types.includes(file.type) && !isHeic(file)) return 'Only JPEG, PNG and WebP photos can be used.';
  return null;
}

/**
 * Finds the largest size and best quality that encode to at most `maxBytes`. `encode(width, height, quality)` -> Promise<number | null> (the encoded size, or null when the browser cannot encode).
 * Quality is searched by bisection from maxQuality down to minQuality at the full size; if even minQuality is too big the size shrinks by 15 % and it tries again, until the longest edge
 * would fall below minEdge. -> { width, height, quality, bytes } | null. Pure: Node tests drive it with a fake encoder.
 */
export async function searchEncode(encode, start, opts = {}) {
  const { maxBytes, minEdge, minQuality, maxQuality } = { ...MARKER_PHOTO, ...opts };
  let { width, height } = start;
  for (let step = 0; step < 12; step++) {
    if (Math.max(width, height) < Math.min(minEdge, Math.max(start.width, start.height))) return null;
    const top = await encode(width, height, maxQuality);
    if (top === null) return null;
    if (top <= maxBytes) return { width, height, quality: maxQuality, bytes: top };
    const low = await encode(width, height, minQuality);
    if (low !== null && low <= maxBytes) {
      let lo = minQuality, hi = maxQuality, best = { width, height, quality: minQuality, bytes: low };
      for (let i = 0; i < 6; i++) {
        const q = (lo + hi) / 2, n = await encode(width, height, q);
        if (n !== null && n <= maxBytes) { lo = q; best = { width, height, quality: Math.round(q * 1000) / 1000, bytes: n }; } else hi = q;
      }
      return best;
    }
    width = Math.round(width * 0.85); height = Math.round(height * 0.85);
  }
  return null;
}

/** The JPEG without its metadata segments (APP1-APP15: EXIF, XMP, ICC profile, maker notes; COM comments). Canvas output normally has none, but Chromium adds an sRGB profile; this makes the rule independent of the browser. */
export function stripJpegMetadata(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return bytes;
  const out = [bytes.subarray(0, 2)];
  let i = 2;
  while (i + 3 < bytes.length && bytes[i] === 0xFF) {
    const m = bytes[i + 1];
    if (m === 0xDA || m === 0xD9) break; // image data (or the end) follows
    const end = i + 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
    if (end > bytes.length) return bytes;
    if (!((m >= 0xE1 && m <= 0xEF) || m === 0xFE)) out.push(bytes.subarray(i, end));
    i = end;
  }
  out.push(bytes.subarray(i));
  const total = out.reduce((n, x) => n + x.length, 0), res = new Uint8Array(total);
  let o = 0; for (const x of out) { res.set(x, o); o += x.length; }
  return res;
}

const toBlob = (canvas, q) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', q));

/**
 * @param {File|Blob} file
 * @returns {Promise<{ ok: true, blob: Blob, mime: string, width: number, height: number, bytes: number, quality: number } | { ok: false, code: string, message: string }>}
 */
export async function prepareMarkerPhoto(file) {
  const why = checkFile(file);
  if (why) return { ok: false, code: 'file', message: why };
  let bmp = null;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { try { bmp = await createImageBitmap(file); } catch { bmp = null; } }
  if (!bmp) {
    return isHeic(file)
      ? { ok: false, code: 'heic', message: 'This browser cannot open HEIC/HEIF photos. Choose a JPEG, PNG or WebP, or set the camera to "Most compatible".' }
      : { ok: false, code: 'decode', message: 'That photo could not be read. Try another one.' };
  }
  try {
    const start = fitSize(bmp.width, bmp.height);
    if (Math.min(start.width, start.height) < 16) return { ok: false, code: 'small', message: 'That photo is too narrow to use.' };
    if (Math.max(bmp.width, bmp.height) < 320) return { ok: false, code: 'small', message: 'That photo is too small (at least 320 px on its longest side).' };
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return { ok: false, code: 'canvas', message: 'This browser cannot process photos.' };
    const render = async (w, h, q) => {
      canvas.width = w; canvas.height = h;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(bmp, 0, 0, w, h);
      const blob = await toBlob(canvas, q);
      return blob && blob.type === 'image/jpeg' ? blob : null; // some browsers silently answer PNG when JPEG is unsupported
    };
    const found = await searchEncode(async (w, h, q) => (await render(w, h, q))?.size ?? null, start);
    if (!found) return { ok: false, code: 'too-big', message: 'That photo could not be made small enough (300 KB) without losing too much detail. Try another one.' };
    const raw = await render(found.width, found.height, found.quality);
    const blob = raw ? new Blob([stripJpegMetadata(new Uint8Array(await raw.arrayBuffer()))], { type: 'image/jpeg' }) : null;
    if (!blob || blob.size > MARKER_PHOTO.maxBytes) return { ok: false, code: 'too-big', message: 'That photo could not be made small enough. Try another one.' };
    return { ok: true, blob, mime: 'image/jpeg', width: found.width, height: found.height, bytes: blob.size, quality: found.quality };
  } finally { bmp.close?.(); }
}
