// One marker photo thumbnail. The frame shows a placeholder while the photo is pending; the <img> stays invisible (class is-ready is absent) until
// its bytes are fetched AND decoded, and only then is it revealed. A failed load shows the frame's unavailable state and can be retried.
// A cancelled load (gallery closed, rerender) is abandoned: its late answer is ignored and the image is left without a source.
// No DOM building and no imports here; ui.js builds the elements and passes them in, so tests/markerphotos-thumb-unit.mjs can run this in Node.
function decoded(img) {
  if (typeof img.decode === 'function') return img.decode();
  return new Promise((ok, bad) => { img.onload = () => ok(); img.onerror = () => bad(new Error('The image did not load.')); });
}

export function createThumb({ frame, img, fetchUrl, onState = () => {} }) {
  let state = 'idle', run = 0; // run: the id of the newest load; an older load that finishes is ignored
  const set = (s) => { state = s; frame.dataset.state = s; onState(s); };
  const clear = () => { img.classList.remove('is-ready'); img.removeAttribute('src'); };

  async function start() {
    if (state === 'loading' || state === 'loaded') return; // never a second fetch for the same frame
    const mine = ++run;
    set('loading');
    try {
      const url = await fetchUrl();
      if (mine !== run) return;
      img.src = url;
      await decoded(img);
      if (mine !== run) return;
      img.classList.add('is-ready');
      set('loaded');
    } catch {
      if (mine !== run) return;
      clear();
      set('failed');
    }
  }

  return {
    frame,
    start,
    get state() { return state; },
    /** Abandons a pending load. A loaded or failed thumbnail is left as it is. */
    cancel() { if (state !== 'loading') return; run++; clear(); set('idle'); },
    /** Tries a failed load again. */
    retry() { if (state !== 'failed') return start(); set('idle'); return start(); },
  };
}
