// Trip Funds: the standalone window (opened from the Party Members section of a shared trip, /trip-funds/?trip=<id>). It exists in the build only
// when VITE_TRIP_FUNDS=1 (see vite.config.js). The trip id in the address is an identifier, not permission: every call is checked by the database
// for the signed-in person, and a person who is not (or no longer) a joined member sees nothing. The sign-in is the main app's: same site, same session.
import '../src/styles.css';
import '../src/tripfunds/tripfunds.css';
import { applyTheme } from '../src/theme.js';
import { configured, createSupabaseAdapter } from '../src/sync/supabase.js';
import { createTripFundsApi } from '../src/tripfunds/api.js';
import { createTripsApi } from '../src/sharedtrip/api.js';
import { mountTripFunds } from '../src/tripfunds/ui.js';

applyTheme();
const root = document.getElementById('trip-funds');
const main = new URL('../', document.baseURI).href;
const message = (text) => {
  const p = document.createElement('p'); p.className = 'tf-gone'; p.id = 'tf-message'; p.textContent = text;
  const a = document.createElement('a'); a.className = 'btn'; a.href = main; a.textContent = 'Back to the map';
  root.replaceChildren(p, a);
};
const tripId = new URLSearchParams(location.search).get('trip') || '';

if (import.meta.env.VITE_TRIP_FUNDS !== '1') message('Trip Funds is not available in this build.');
else if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tripId)) message('Open Trip Funds from the Party Members section of a shared trip.');
else if (!configured()) message('Trip Funds needs an account, and this build has none.');
else {
  const adapter = await createSupabaseAdapter({ redirectTo: location.href });
  const session = await adapter.getSession();
  if (!session) message('Sign in in the main app, then open Trip Funds again.');
  else {
    let tripName = '';
    try { tripName = (await createTripsApi(adapter.client).list()).find((t) => t.id === tripId)?.name || ''; } catch { /* the name is optional */ }
    const ui = mountTripFunds({ root, api: createTripFundsApi(adapter.client), tripId, tripName, onBack: () => { location.href = main; } });
    // A notification link carries ?tab=requests (an unknown value is ignored); the window still opens on the overview otherwise.
    const wanted = new URLSearchParams(location.search).get('tab');
    if (['requests', 'expense', 'ledger', 'settings'].includes(wanted)) ui.show(wanted);
    adapter.onAuthChange((event) => { if (event === 'SIGNED_OUT') { ui.destroy(); message('You are signed out. Sign in in the main app to see this fund.'); } });
    window.addEventListener('pageshow', (e) => { if (e.persisted) ui.refresh(); });
  }
}
