// The marker photo journal exists in a build ONLY when VITE_MARKER_PHOTOS=1 (not an approved production flag: the production deploy script refuses it, so no production bundle can contain the UI).
// Everything else loads this feature through here: with the flag off the dynamic import below is removed from the bundle and every caller gets null.
export const MARKER_PHOTOS_BUILD = import.meta.env.VITE_MARKER_PHOTOS === '1';
export const loadMarkerPhotos = () => (import.meta.env.VITE_MARKER_PHOTOS === '1' ? import('./ui.js') : Promise.resolve(null));
