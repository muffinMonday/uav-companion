// Shared trips in the interface: the "Party Members" section of a trip's screen, and the trip invitations shown in the Friends tab.
// Built only when this build has accounts (see sync-ui.js). The sync itself is sharedtrip/engine.js.
import { createTripsApi } from './sharedtrip/api.js';
import { createSharedTrips } from './sharedtrip/engine.js';
import { log } from './log.js';
import { describeWhen } from './sync/core.js';
import { presenceText } from './social.js';
import { avatarEl } from './avatars.js';
import { profileBits } from './profile-ui.js';
import { profileTrigger, setProgressionSource } from './profile-popover.js';
import { getProgression } from './progression-api.js';
import { createLive, FRIENDS } from './live.js';
import { createLiveLayer } from './livemap.js';
import { createAutoShare } from './autoshare.js';
import { createSocial } from './social.js';
import { getPrivacy, setPrivacy, onPrivacyChange } from './privacy.js';
import { createBackoff, canPoll } from './backoff.js';
import { showModalQuiet } from './touch.js';
import { fundsSection, fundsCard } from './tripfunds/party-section.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const WHO_KEY = 'uavzones.v1.sharedwho';
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** The one-time question before automatic sharing (autoshare.js): Enable sharing -> 'on', Keep off -> 'off' (never asked again), Not now or Escape -> 'later' (asked again next session). */
function askShareConsent({ party, friends }) {
  const who = party && friends ? 'someone in your party or a friend is' : party ? 'someone in your party is' : 'a friend is';
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'splash'; dlg.id = 'autoshare-consent'; dlg.setAttribute('aria-labelledby', 'autoshare-consent-title');
    let answer = 'later';
    const h = el('h2', '', 'Share your location automatically?'); h.id = 'autoshare-consent-title';
    const btn = (id, text, value, cls) => { const b = el('button', cls, text); b.type = 'button'; b.id = id; b.addEventListener('click', () => { answer = value; dlg.close(); }); return b; };
    const row = el('div', 'btn-row');
    row.append(btn('autoshare-enable', 'Enable sharing', 'on', 'btn primary'), btn('autoshare-later', 'Not now', 'later', 'btn small'), btn('autoshare-keepoff', 'Keep off', 'off', 'btn small'));
    dlg.append(h,
      el('p', 'hint', 'When ' + who + ' online, this app can start sharing your location with them by itself, in this and future sessions, so you do not have to switch it on each time. Only while this page is open; party members and friends see you on the map. Your browser still asks for location permission.'),
      el('p', 'hint', 'Sharing stops when nobody eligible is online any more, or when you press Stop. You can change this at any time in Privacy settings.'),
      row);
    dlg.addEventListener('close', () => { dlg.remove(); resolve(answer); });
    document.body.append(dlg);
    showModalQuiet(dlg);
  });
}

/** `handle` is what initSyncUI returns ({ sync, adapter, onChange, open }); `cloud` is the holder the dashboard reads. Returns the hooks the trips screen uses. */
export function initPartyUI({ handle, store, panel, toast, cloud, map }) {
  const api = createTripsApi(handle.adapter.client);
  const progression = getProgression(handle.adapter.client);
  setProgressionSource(progression); // party members' profile popovers show rank and achievements
  const eng = createSharedTrips({ store, api });
  // Live locations: sending this device's position (only when the person turns it on, for one trip) and drawing the party's on the map
  const live = createLive({ api, getTrip: (id) => store.getTrip(id) });
  const layer = map ? createLiveLayer(map) : null;
  const HIDE_KEY = 'uavzones.v1.livehide'; // trips whose party this person chose not to see on the map (and 'friends': friends' pins)
  const hiddenTrips = (() => { try { const a = JSON.parse(localStorage.getItem(HIDE_KEY) || '[]'); return new Set(Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []); } catch { return new Set(); } })();
  const saveHidden = () => { try { localStorage.setItem(HIDE_KEY, JSON.stringify([...hiddenTrips])); } catch { /* ignore */ } };
  // positions are looked for only while someone else is sharing (list_my_trips says so: live_active); until the server has said, or if it does not say, as before
  const wantsLive = () => !!handle.sync.status().session && store.trips().some((t) => t.shared) && (eng.snapshot().liveActive ?? 1) > 0;
  const signedIn = () => !!handle.sync.status().session;
  // Friends: who is online now (list_friends, every 30 s while the page is visible), for automatic sharing and for looking for friends' positions
  const social = createSocial(handle.adapter.client);
  let friendList = [];
  const friendWait = createBackoff({ base: 30000, max: 300000, name: 'friends-online' });
  const friendsOnline = () => friendList.filter((f) => f.status === 'friends' && f.online === true).length;
  async function loadFriends() {
    if (!signedIn() || !canPoll() || !friendWait.ready()) return;
    try { friendList = await social.list(); friendWait.ok(); } catch (e) { friendWait.fail(e); return; }
    autoshare.evaluate();
  }
  // Automatic sharing (autoshare.js): starts and stops sharing by itself, after the person said yes once
  const autoshare = createAutoShare({
    live, privacy: { get: getPrivacy, set: setPrivacy }, signedIn, friendsOnline,
    trips: () => store.trips().filter((t) => t.shared).map((t) => ({ id: t.id, online: eng.snapshot().online[t.id] ?? 0, endDate: t.endDate })),
    consent: askShareConsent,
  });
  onPrivacyChange(() => autoshare.evaluate()); // the master switch in the privacy settings
  let view = null; // the trips screen: { refresh() }
  const members = new Map();   // trip id -> { rev, list }
  const asking = new Set();
  const openParty = new Set(); // trips whose Party Members section is unfolded
  const invitable = new Map(); // trip id -> [{ friendship_id, display_name }]
  const openVersions = new Set(), versionsOf = new Map(); // the "Earlier versions" lists that are unfolded, and what they showed

  const refresh = () => view?.refresh?.();
  async function loadMembers(id, { force = false } = {}) {
    const rev = eng.snapshot().trips[id]?.members_rev ?? null;
    const have = members.get(id);
    if (asking.has(id) || (!force && have && have.rev === rev)) return;
    asking.add(id);
    let changed = true;
    try {
      const list = await eng.members(id);
      changed = !have || JSON.stringify(have.list) !== JSON.stringify(list); // a refresh that finds nothing new does not redraw the screen
      members.set(id, { rev, list });
      if (store.getTrip(id)?.shared?.owner) invitable.set(id, await eng.invitable(id));
    } catch { /* shown as loading; the next check tries again */ }
    asking.delete(id);
    if (changed) refresh();
  }
  // while a trip's Party Members is open, look every 30 s for who is online
  setInterval(() => {
    if (!signedIn() || document.visibilityState !== 'visible') return;
    const id = document.querySelector('#trip-detail:not([hidden]) .trip-party[open]')?.dataset.trip;
    if (id) loadMembers(id, { force: true });
  }, 30000);

  // ---------- keeping the engine running while signed in
  let started = false;
  function lifecycle() {
    const s = handle.sync.status().session;
    if (s && !started) {
      let who = null; try { who = localStorage.getItem(WHO_KEY); } catch { /* ignore */ }
      if (who && who !== s.email) eng.reset(); // another person signed in on this device: shared trips here are not theirs
      try { localStorage.setItem(WHO_KEY, s.email); } catch { /* ignore */ }
      started = true; eng.start(); live.startPolling(wantsLive, () => friendsOnline() > 0); live.poll(); loadFriends();
    } else if (!s && started) {
      started = false; eng.stop(); live.stopAll(); live.stopPolling(); layer?.clear(); friendList = [];
      if (!store.trips().some((t) => t.shared)) eng.reset(); // the device was wiped at sign-out: forget the shared-trip bookkeeping too
    }
  }
  setInterval(() => { if (started) loadFriends(); }, 30000);
  setInterval(() => { if (started && canPoll()) autoshare.evaluate(); }, 15000); // who is online in the trips changes with the trip poll
  eng.onChange(() => {
    autoshare.evaluate();
    for (const id of live.sharingIds()) if (id !== FRIENDS && !store.getTrip(id)?.shared) live.stop(id, 'You are no longer in this trip, so sharing your location stopped.');
    for (const m of eng.takeNotices()) toast(m, 9000);
    cloud.friends?.recount?.();
    refresh();
  });
  handle.onChange(lifecycle);
  lifecycle();
  document.addEventListener('visibilitychange', () => { if (started && document.visibilityState === 'visible') { eng.nudge().then(() => { if (wantsLive()) live.poll(); }); } });
  window.addEventListener('pagehide', () => { live.stopAll(); }); // closing the page ends sharing (the server forgets a position after 2 minutes in any case)


  // ---------- the indicator that stays on screen while this device is sharing
  const chip = el('div', 'live-chip'); chip.id = 'live-chip'; chip.hidden = true; chip.setAttribute('role', 'status');
  const chipText = el('span'); const chipStop = el('button', 'btn small', 'Stop'); chipStop.type = 'button'; chipStop.setAttribute('aria-label', 'Stop sharing my location');
  chipStop.addEventListener('click', () => { for (const id of live.sharingIds()) autoshare.handStopped(id); live.stopAll('Sharing your location stopped.'); });
  chip.append(chipText, chipStop); document.body.append(chip);
  function updateChip() {
    const ids = live.sharingIds();
    chip.hidden = !ids.length;
    if (ids.length) {
      const trips = ids.filter((id) => id !== FRIENDS), fr = ids.includes(FRIENDS);
      const to = [...(trips.length === 1 ? [`“${store.getTrip(trips[0])?.name ?? 'your party'}”`] : trips.length ? [`${trips.length} trips`] : []), ...(fr ? ['friends'] : [])];
      chipText.textContent = 'Sharing your location with ' + to.join(' and ');
    }
  }
  let liveSig = '';
  live.onChange((s) => {
    layer?.update(s.others, hiddenTrips);
    // rank rings: only for people already on the map; one call for those not held yet, answered from the cache otherwise. A failure leaves the pins as they are.
    // Party members are named by their member id, friends by the friendship id (two kinds, merged: the ids never clash).
    if (layer && s.others.length) {
      const ids = (rel) => s.others.filter((o) => (o.relation === 'friend') === (rel === 'friend')).map((o) => o.member_id);
      const ask = (kind) => (ids(kind).length ? progression.many(kind, ids(kind)) : Promise.resolve(new Map()));
      Promise.all([ask('member'), ask('friend')]).then(([a, b]) => layer.setRanks(new Map([...a, ...b]))).catch((e) => log.warn('party', 'ranks did not load', e));
    }
    for (const m of live.takeNotices()) toast(m, 9000);
    updateChip();
    // redraw the trip screen only when who is sharing changes, not on every new position (that would reset anything being typed)
    const sig = JSON.stringify([Object.entries(s.sharing).map(([id, v]) => [id, v.status, v.error]), s.others.map((o) => [o.trip_id, o.member_id])]);
    if (sig !== liveSig) { liveSig = sig; refresh(); }
  });

  // ---------- the section of a trip's screen
  const say = (m) => toast(m, 5000);
  const fail = (e) => say(e.message || String(e));
  async function share(t) {
    if (!confirm(`Share “${t.name}” with friends? Its ${plural(store.items().filter((i) => i.tripId === t.id).length, 'marker')} and details are stored on the server and shown to the friends you invite, who can then edit them. Your Home marker and your check-ins are never shared.`)) return;
    try { await eng.share(t.id); openParty.add(t.id); say('Shared. Invite friends in Party Members.'); } catch (e) { fail(e); }
    refresh();
  }
  async function leave(t) {
    if (!confirm(`Leave “${t.name}”? It stays on this device as a private trip, no longer updated.`)) return;
    try { await eng.leave(t.id); say('You left the trip. It is now a private copy.'); } catch (e) { fail(e); }
    refresh();
  }
  /** The owner deletes the shared trip for everyone, then the local trip. */
  async function deleteShared(t) {
    try { await eng.deleteShared(t.id); return true; } catch (e) { fail(e); return false; }
  }
  const statusText = (t) => {
    if (!signedIn()) return 'Sign in to sync changes with the party.';
    const st = eng.snapshot().trips[t.id];
    if (!st) return 'Checking…';
    if (st.status === 'error') return 'Could not sync: ' + st.error + '. Your changes stay on this device and will be tried again.';
    if (st.status === 'pending') return 'Waiting to save your changes…';
    if (st.status === 'syncing') return 'Saving…';
    return 'Up to date' + (st.lastBy ? ' · last change by ' + st.lastBy : '') + '.';
  };

  /** Which setting's help is open in a trip's Party Members section ('live', 'map' or none): kept here so toggling a switch (which redraws the section) does not close it. */
  const openHelp = new Map();
  function settingRow(tripId, id, label, text) {
    const row = el('div', 'switch party-setting');
    const name = el('label', 'party-setting-name', label); name.htmlFor = id === 'live' ? 'party-live' : 'party-map';
    const q = el('button', 'help-btn', '?'); q.type = 'button';
    const noteId = `party-help-${id}-${tripId}`;
    q.setAttribute('aria-label', `About “${label}”`); q.setAttribute('aria-controls', noteId);
    const note = el('p', 'hint party-help', text); note.id = noteId;
    const paint = () => { const on = openHelp.get(tripId) === id; note.hidden = !on; q.setAttribute('aria-expanded', String(on)); };
    q.addEventListener('click', () => {
      const on = openHelp.get(tripId) === id;
      if (on) openHelp.delete(tripId); else openHelp.set(tripId, id);
      for (const o of row.parentElement?.querySelectorAll('.party-help-owner') ?? []) o.dispatchEvent(new CustomEvent('repaint'));
      paint();
    });
    q.classList.add('party-help-owner'); q.addEventListener('repaint', paint);
    row.append(el('span', 'party-setting-label'));
    row.firstChild.append(name, q);
    paint();
    return { row, note };
  }

  function section(t) {
    const box = el('details', 'trip-party'); box.dataset.trip = t.id;
    box.open = openParty.has(t.id);
    box.addEventListener('toggle', () => { if (box.open) openParty.add(t.id); else openParty.delete(t.id); });
    const mem = members.get(t.id)?.list;
    box.append(el('summary', '', 'Party Members' + (t.shared ? ` (${mem ? mem.filter((m) => m.status === 'joined').length : eng.snapshot().trips[t.id]?.members ?? '…'})` : '')));

    if (!t.shared) {
      box.append(el('p', 'hint', 'Plan this trip with friends. Party members can edit the trip and its markers; only you can delete it.'));
      if (!signedIn()) {
        const b = el('button', 'btn small', 'Sign in…'); b.type = 'button'; b.addEventListener('click', () => handle.open());
        box.append(b, el('small', 'hint', ' Sign-in is under the shield button.'));
      } else {
        const b = el('button', 'btn small primary', 'Share this trip'); b.type = 'button'; b.addEventListener('click', () => share(t));
        box.append(b);
      }
      return box;
    }

    loadMembers(t.id);
    const owner = !!t.shared.owner;
    const status = el('p', 'hint party-status', statusText(t)); status.setAttribute('role', 'status');
    box.append(status);
    const mine = live.snapshot().sharing[t.id];
    // Each setting is one row, "label ? toggle"; its explanation sits behind the ? button and opens inline under the row (one open at a time per trip, kept across redraws).
    const help = (id, label, text) => settingRow(t.id, id, label, text);
    const liveRow = help('live', 'Share my location with the party', 'Only while this page is open: the others in the party see where you are on the map. With automatic sharing on (privacy settings) it starts by itself when another party member is online; switching it off here keeps it off for this trip until you switch it on again. It stops when you close the page, sign out or leave the trip.');
    const sw = liveRow.row;
    const cb = el('input'); cb.type = 'checkbox'; cb.id = 'party-live'; cb.checked = !!mine; cb.disabled = !signedIn();
    cb.addEventListener('change', () => {
      if (cb.checked) { const r = live.start(t.id); if (!r.ok) { cb.checked = false; say(r.reason); } else autoshare.handStarted(t.id); } else { autoshare.handStopped(t.id); live.stop(t.id); }
      updateChip(); refresh();
    });
    sw.append(cb); box.append(sw, liveRow.note);
    if (mine) box.append(el('p', 'hint party-live-status', mine.status === 'error' ? 'Could not send your position: ' + mine.error : mine.accuracy ? `Sharing your location · accurate to about ${Math.round(mine.accuracy)} m` : 'Waiting for a position…'));
    const mapRow = help('map', 'Show the party on the map', 'Pins with names for the party members who are sharing their location.');
    const sw2 = mapRow.row;
    const cb2 = el('input'); cb2.type = 'checkbox'; cb2.id = 'party-map'; cb2.checked = !hiddenTrips.has(t.id);
    cb2.addEventListener('change', () => { if (cb2.checked) hiddenTrips.delete(t.id); else hiddenTrips.add(t.id); saveHidden(); layer?.update(live.snapshot().others, hiddenTrips); });
    sw2.append(cb2); box.append(sw2, mapRow.note);
    const sharers = new Map(live.snapshot().others.filter((o) => o.trip_id === t.id).map((o) => [o.member_id, o]));
    if (!mem) box.append(el('p', 'hint', 'Loading the party…'));
    else {
      const ul = el('ul', 'party-list');
      for (const m of mem) {
        const li = el('li', 'party-row');
        const who = el('span', 'party-who');
        if (m.online !== null && m.online !== undefined) { const dot = el('i', 'presence ' + (m.online ? 'on' : 'off')); dot.setAttribute('aria-hidden', 'true'); who.append(dot); }
        const pt = m.status === 'joined' ? presenceText(m, describeWhen) : '';
        if (m.status === 'joined') who.append(profileTrigger(avatarEl(m.avatar, m.display_name, 24), m, pt), ' ');
        who.append(m.status === 'joined' ? profileTrigger(el('b', '', m.display_name), m, pt) : el('b', '', m.display_name));
        if (m.is_me) who.append(' ', el('span', 'badge', 'You'));
        if (m.role === 'owner') who.append(' ', el('span', 'badge ok', 'Owner'));
        if (m.status === 'invited') who.append(' ', el('span', 'badge', 'Invited'));
        if (pt) who.append(' ', el('small', 'presence-text', pt));
        if (sharers.has(m.member_id)) who.append(' ', el('small', 'presence-text', '📍 sharing their location'));
        if (m.status === 'joined') who.append(...profileBits(m));
        li.append(who);
        if (sharers.has(m.member_id)) {
          const sb = el('button', 'btn small', 'Show on map'); sb.type = 'button';
          sb.addEventListener('click', () => { if (layer?.focus(m.member_id)) panel.closeIfPhone(); else say('Turn on “Show the party on the map” to see them.'); });
          li.append(sb);
        }
        if (owner && m.role !== 'owner') {
          const b = el('button', 'btn small', m.status === 'invited' ? 'Cancel invite' : 'Remove'); b.type = 'button';
          b.addEventListener('click', async () => {
            if (m.status === 'joined' && !confirm(`Remove ${m.display_name} from the trip? They keep a private copy.`)) return;
            try { await eng.removeMember(t.id, m.member_id); members.delete(t.id); } catch (e) { fail(e); }
            refresh();
          });
          li.append(b);
        }
        ul.append(li);
      }
      box.append(ul);
    }
    if (owner) {
      const list = invitable.get(t.id);
      const row = el('form', 'party-invite');
      if (list && list.length) {
        const sel = el('select'); sel.setAttribute('aria-label', 'Friend to invite');
        for (const f of list) { const o = el('option', '', f.display_name); o.value = f.friendship_id; sel.append(o); }
        const b = el('button', 'btn small', 'Invite'); b.type = 'submit';
        row.append(sel, b);
        row.addEventListener('submit', async (e) => {
          e.preventDefault();
          try { await eng.invite(t.id, sel.value); members.delete(t.id); invitable.delete(t.id); say('Invitation sent.'); } catch (err) { fail(err); }
          refresh();
        });
      } else if (list) {
        row.append(el('small', 'hint', 'No friends to invite: they are all in this trip, or you have no friends yet. '));
        const b = el('button', 'btn small', 'Open Friends'); b.type = 'button'; b.addEventListener('click', () => panel.open('friends'));
        row.append(b);
      }
      box.append(row);
    } else {
      const b = el('button', 'btn small', 'Leave trip'); b.type = 'button'; b.addEventListener('click', () => leave(t));
      box.append(el('p', 'hint', 'You can edit this trip and its markers. Only the owner can delete it.'), b);
    }
    // earlier versions, loaded when opened
    const vbox = el('details', 'party-versions');
    vbox.append(el('summary', '', 'Earlier versions'));
    vbox.open = openVersions.has(t.id);
    const fill = (vs) => {
      vbox.querySelectorAll('.party-version, .hint').forEach((n) => n.remove());
      vbox.append(el('small', 'hint', vs.length ? 'Every change is kept for 30 days (the last 20). Restoring one replaces the trip for the whole party; the current version is kept too.' : 'No earlier versions yet.'));
      for (const v of vs) {
        const r = el('div', 'party-version');
        const by = el('span', 'party-ver-who'); by.append(avatarEl(v.updated_by_avatar, v.updated_by_name, 20), ' ', `${describeWhen(v.updated_at)} · ${v.updated_by_name} · ${plural(v.markers, 'marker')}`);
        r.append(by);
        const b = el('button', 'btn small', 'Restore'); b.type = 'button';
        b.addEventListener('click', async () => {
          if (!confirm('Restore this version for the whole party? The current version is kept, so this can be undone.')) return;
          try { await eng.restore(t.id, v.rev); say('Restored.'); } catch (e) { fail(e); }
          versionsOf.delete(t.id); refresh();
        });
        r.append(b); vbox.append(r);
      }
    };
    const load = async () => { try { const vs = await eng.versions(t.id); versionsOf.set(t.id, vs); fill(vs); } catch (e) { vbox.append(el('small', 'hint', e.message)); } };
    if (versionsOf.has(t.id)) fill(versionsOf.get(t.id));
    vbox.addEventListener('toggle', () => { if (vbox.open) { openVersions.add(t.id); load(); } else openVersions.delete(t.id); });
    if (vbox.open && !versionsOf.has(t.id)) load();
    box.append(vbox);
    return box;
  }

  // ---------- invitations, for the Friends tab
  function invitationsCard() {
    const inv = eng.snapshot().invitations;
    if (!inv.length) return null;
    const c = el('div', 'card'); c.id = 'party-invites';
    c.append(el('h2', '', 'Trip invitations'));
    for (const i of inv) {
      const r = el('div', 'fr-row');
      const who = el('div', 'fr-who'); who.append(el('b', '', i.name), el('small', '', `from ${i.ownerName}${i.startDate ? ' · ' + i.startDate + (i.endDate && i.endDate !== i.startDate ? ' to ' + i.endDate : '') : ''}`));
      const bs = el('div', 'fr-actions');
      const yes = el('button', 'btn small', 'Join'); yes.type = 'button';
      yes.addEventListener('click', async () => { try { await eng.respond(i.id, true); say(`You joined “${i.name}”. It is in your Trips.`); } catch (e) { fail(e); } cloud.friends?.recount?.(); refresh(); });
      const no = el('button', 'btn small', 'Decline'); no.type = 'button';
      no.addEventListener('click', async () => { try { await eng.respond(i.id, false); } catch (e) { fail(e); } cloud.friends?.recount?.(); });
      bs.append(yes, no); r.append(who, bs); c.append(r);
    }
    return c;
  }

  // Trip Funds (only in a build made with VITE_TRIP_FUNDS=1; otherwise both return null). Phase 7: the controls live on the trip's detail page and a
  // compact read-only line on its card in the Trips list, not in the Party Members section above. Same permissions: only the owner is offered Enable.
  const fundsFor = (t, fn, extra) => (t?.shared && signedIn() ? fn({ client: handle.adapter.client, trip: t.id, onChange: refresh, ...extra }) : null);
  const party = {
    section, invitationsCard, leave, deleteShared,
    /** The Trip Funds block for a shared trip's detail page (enable form for the owner, summary and Open button for every joined member), or null. */
    fundsDetail: (t) => fundsFor(t, fundsSection, { owner: !!t.shared?.owner, members: members.get(t.id)?.list ?? [] }),
    /** The read-only Trip Funds line for a trip card (manager and cash left), or null when the trip has no fund or it is not known yet. */
    fundsCard: (t) => fundsFor(t, fundsCard),
    invitations: () => eng.snapshot().invitations,
    /** How many people are in a shared trip (joined), or null if not known yet. */
    membersCount: (id) => members.get(id)?.list.filter((m) => m.status === 'joined').length ?? eng.snapshot().trips[id]?.members ?? null,
    ready: signedIn,
    /** Sharing with friends, for the Friends tab: is this device sharing, and are friends' pins on the map. */
    friendShare: {
      sharing: () => live.isSharing(FRIENDS),
      setSharing(on) {
        if (on) { const r = live.start(FRIENDS); if (!r.ok) { say(r.reason); return false; } autoshare.handStarted(FRIENDS); } else { autoshare.handStopped(FRIENDS); live.stop(FRIENDS); }
        updateChip(); return true;
      },
      shown: () => !hiddenTrips.has(FRIENDS),
      setShown(on) { if (on) hiddenTrips.delete(FRIENDS); else hiddenTrips.add(FRIENDS); saveHidden(); layer?.update(live.snapshot().others, hiddenTrips); },
      onChange: (fn) => live.onChange(fn),
    },
    attach(v) { view = v; },
    onChange: (fn) => eng.onChange(fn),
    engine: eng,
  };
  cloud.party = party;
  return party;
}
