// Marker photo thumbnails, no browser: the load state machine (src/markerphotos/thumb.js) and the photo URL cache (src/markerphotos/photo-urls.js).
// Pending, loaded, failed and cancelled loads; the image is revealed only after decode; no second fetch while loading; no object URL for a forgotten photo.
import { createThumb } from '../src/markerphotos/thumb.js';
import { createPhotoUrls } from '../src/markerphotos/photo-urls.js';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const tick = () => new Promise((r) => setTimeout(r, 0));

// A promise we settle by hand, so a test can hold a load pending.
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
// Fake frame and image: a plain object with the classList/attribute calls ui.js relies on.
const fakeEl = () => {
  const cls = new Set(); const attrs = new Map(); const e = { dataset: {}, src: undefined, _cls: cls };
  e.classList = { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) };
  e.removeAttribute = (a) => { attrs.delete(a); if (a === 'src') e.src = undefined; };
  e.setAttribute = (a, v) => attrs.set(a, v); e.getAttribute = (a) => attrs.get(a);
  return e;
};
const mk = (fetchUrl, { decode } = {}) => {
  const frame = fakeEl(); const states = []; const img = fakeEl(); img.decode = decode;
  const t = createThumb({ frame, img, fetchUrl, onState: (s) => states.push(s) });
  ok(t.frame === frame, 'the controller exposes its frame (the gallery observes it)');
  return { t, frame, img, states };
};

// ---- pending: the frame shows a placeholder; the image is hidden and has no source
{
  const f = deferred(); let calls = 0;
  const { t, frame, img: i } = mk(() => { calls++; return f.promise; }, { decode: async () => {} });
  const p = t.start();
  ok(t.state === 'loading' && frame.dataset.state === 'loading', 'pending: the frame is in the loading state');
  ok(i.src === undefined && !i._cls.has('is-ready'), 'pending: the image has no source and is not revealed');
  await t.start(); // a second ask while pending
  ok(calls === 1, 'pending: a second start does not fetch again');
  f.resolve('blob:a'); await p;
}

// ---- success: fetched, decoded, then revealed
{
  const d = deferred();
  const { t, frame, img: i, states } = mk(async () => 'blob:ok', { decode: () => d.promise });
  const p = t.start();
  await tick();
  ok(i.src === 'blob:ok' && !i._cls.has('is-ready') && t.state === 'loading', 'decoding: the source is set but the image is not revealed until decode succeeds');
  d.resolve(); await p;
  ok(t.state === 'loaded' && frame.dataset.state === 'loaded' && i._cls.has('is-ready'), 'success: revealed after decode');
  ok(states.join(',') === 'loading,loaded', 'success: the state sequence is loading then loaded');
  await t.start();
  ok(t.state === 'loaded', 'success: starting a loaded thumbnail does nothing');
}

// ---- failed: fetch error, and decode error, each leave the image hidden and offer Retry
{
  const { t, frame, img: i } = mk(async () => { throw new Error('network'); });
  await t.start();
  ok(t.state === 'failed' && frame.dataset.state === 'failed' && !i._cls.has('is-ready') && i.src === undefined, 'failed fetch: unavailable state, image never revealed');
}
{
  const { t, img: i } = mk(async () => 'blob:bad', { decode: async () => { throw new Error('EncodingError'); } });
  await t.start();
  ok(t.state === 'failed' && !i._cls.has('is-ready') && i.src === undefined, 'failed decode: the bytes are dropped, unavailable state, image never revealed');
}
{
  // Retry: a failed thumbnail fetches again and then succeeds
  let n = 0;
  const { t, img: i } = mk(async () => { n++; if (n === 1) throw new Error('first'); return 'blob:second'; }, { decode: async () => {} });
  await t.start();
  ok(t.state === 'failed', 'retry: the first attempt fails');
  await t.retry();
  ok(n === 2 && t.state === 'loaded' && i._cls.has('is-ready'), 'retry: the second attempt fetches and reveals the image');
}

// ---- cancelled: a load abandoned while its fetch is pending must not touch the image when the answer comes late
{
  const f = deferred();
  const { t, frame, img: i, states } = mk(() => f.promise, { decode: async () => {} });
  const p = t.start();
  t.cancel();
  ok(t.state === 'idle' && frame.dataset.state === 'idle', 'cancel while fetching: back to idle');
  f.resolve('blob:late'); await p;
  ok(i.src === undefined && !i._cls.has('is-ready') && t.state === 'idle', 'cancel while fetching: the late answer is ignored');
  ok(states.join(',') === 'loading,idle', 'cancel while fetching: states loading then idle, nothing after');
  const again = t.start();
  ok(t.state === 'loading', 'after cancel: a new start is allowed');
  await again;
  ok(t.state === 'loaded' && i._cls.has('is-ready'), 'after cancel: the new start loads and reveals the image');
}
{
  // cancel while decoding: the source is removed and the late decode result is ignored
  const d = deferred();
  const { t, img: i } = mk(async () => 'blob:x', { decode: () => d.promise });
  const p = t.start();
  await tick();
  t.cancel();
  ok(i.src === undefined && t.state === 'idle', 'cancel while decoding: the source is removed');
  d.resolve(); await p;
  ok(!i._cls.has('is-ready') && t.state === 'idle', 'cancel while decoding: a late successful decode does not reveal the image');
}
{
  // cancel after success is a no-op: a loaded image stays
  const { t, img: i } = mk(async () => 'blob:y', { decode: async () => {} });
  await t.start(); t.cancel();
  ok(t.state === 'loaded' && i._cls.has('is-ready') && i.src === 'blob:y', 'cancel after success: nothing changes');
}

// ---- photo URL cache
{
  const made = []; const revoked = []; let fetches = 0; const gate = deferred();
  const cache = createPhotoUrls({
    fetchPhoto: async (id) => { fetches++; await gate.promise; return { id }; },
    makeUrl: (b) => { const u = 'blob:' + b.id + '#' + made.length; made.push(u); return u; },
    revoke: (u) => revoked.push(u),
    max: 2,
  });
  const a1 = cache.get('p1'), a2 = cache.get('p1');
  await tick();
  ok(fetches === 1 && cache.pending() === 1, 'cache: two asks for the same photo share one fetch');
  gate.resolve(); const [u1, u2] = await Promise.all([a1, a2]);
  ok(u1 === u2 && made.length === 1 && cache.size() === 1, 'cache: one object URL for the shared request');
  ok((await cache.get('p1')) === u1 && fetches === 1, 'cache: a ready photo is served without fetching');
  await cache.get('p2'); await cache.get('p3');
  ok(cache.size() === 2 && revoked.length === 1 && revoked[0] === u1, 'cache: the oldest URL is revoked when the LRU is full');
}
{
  // a photo forgotten while its bytes are on the way: no URL is ever created for it
  const made = []; const gate = deferred();
  const cache = createPhotoUrls({ fetchPhoto: async () => { await gate.promise; return {}; }, makeUrl: (b) => { made.push(b); return 'blob:z'; }, revoke: () => {} });
  const p = cache.get('gone');
  cache.forget('gone');
  gate.resolve();
  let err = null; try { await p; } catch (e) { err = e; }
  ok(err?.name === 'AbortError' && made.length === 0 && cache.size() === 0 && cache.pending() === 0, 'cache: a photo forgotten mid-fetch makes no object URL and is not kept');
}
{
  // a failed fetch is not cached: the next ask fetches again
  let n = 0;
  const cache = createPhotoUrls({ fetchPhoto: async () => { n++; if (n === 1) throw new Error('x'); return {}; }, makeUrl: () => 'blob:r', revoke: () => {} });
  let failed = false; try { await cache.get('q'); } catch { failed = true; }
  ok(failed && cache.pending() === 0, 'cache: a failed fetch leaves nothing pending');
  ok((await cache.get('q')) === 'blob:r' && n === 2, 'cache: the next ask after a failure fetches again');
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
