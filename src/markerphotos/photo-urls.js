// Object URLs for marker photos: one fetch per photo at a time (concurrent asks share the same request), a small LRU of ready URLs, and
// no URL created for a photo that was forgotten (deleted, or its gallery went away) while its bytes were still on the way.
// No DOM and no imports, so tests/markerphotos-thumb-unit.mjs can run it in Node with fakes.
export function createPhotoUrls({ fetchPhoto, makeUrl = (b) => URL.createObjectURL(b), revoke = (u) => URL.revokeObjectURL(u), max = 40 }) {
  const ready = new Map(); // photo id -> object URL, oldest first
  const inflight = new Map(); // photo id -> { promise, dropped }

  const remember = (id, url) => {
    ready.set(id, url);
    if (ready.size > max) { const [k, v] = ready.entries().next().value; revoke(v); ready.delete(k); }
  };

  function get(id) {
    if (ready.has(id)) return Promise.resolve(ready.get(id));
    const running = inflight.get(id);
    if (running) return running.promise;
    const rec = { dropped: false, promise: null };
    // Deferred by one microtask so the record is registered before the fetch can finish.
    rec.promise = Promise.resolve()
      .then(() => fetchPhoto(id))
      .then((blob) => {
        if (rec.dropped) { const e = new Error('The photo was forgotten while loading.'); e.name = 'AbortError'; throw e; }
        const url = makeUrl(blob);
        remember(id, url);
        return url;
      })
      .finally(() => { if (inflight.get(id) === rec) inflight.delete(id); });
    inflight.set(id, rec);
    return rec.promise;
  }

  function forget(id) {
    const running = inflight.get(id);
    if (running) { running.dropped = true; inflight.delete(id); }
    const url = ready.get(id);
    if (url) { revoke(url); ready.delete(id); }
  }

  return { get, forget, size: () => ready.size, pending: () => inflight.size };
}
