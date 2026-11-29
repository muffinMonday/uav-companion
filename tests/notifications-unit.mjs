// The notification feed behind the bell's dot and the Activity inbox (src/notifications.js). No browser, no network.
import assert from 'node:assert/strict';
import { createNotificationsFeed, notificationHref } from '../src/notifications.js';

let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; console.log('PASS  ' + m); };
const T = '11111111-1111-4111-8111-111111111111', R = '22222222-2222-4222-8222-222222222222';
const item = (id, read = false, extra = {}) => ({ id, kind: 'tf_request_received', read, available: true, trip_id: T, request_id: R, title: 't', body: 'b', ...extra });
const fakeApi = (state) => ({
  calls: { unread: 0, list: 0, mark: [] },
  async unread() { this.calls.unread++; if (state.fail) throw new Error(state.fail); return state.items.filter((n) => !n.read).length; },
  async list() { this.calls.list++; if (state.fail) throw new Error(state.fail); return { unread: state.items.filter((n) => !n.read).length, items: state.items }; },
  async markRead(ids) { this.calls.mark.push(ids); if (state.markFail) throw new Error('offline'); for (const n of state.items) if (!ids || ids.includes(n.id)) n.read = true; return state.items.filter((n) => !n.read).length; },
});

// routing
ok(notificationHref(item('a'), 'https://x.test/app/') === `https://x.test/app/trip-funds/?trip=${T}&tab=requests&request=${R}`, 'a notification links to the Trip Funds requests screen of its trip and request, relative to the app base');
ok(notificationHref(item('a', false, { request_id: null }), 'https://x.test/') === `https://x.test/trip-funds/?trip=${T}&tab=requests`, 'a notification without a request still opens the requests screen');
ok(notificationHref(item('a', false, { available: false }), 'https://x.test/') === null, 'a stale (unavailable) notification has no link');
ok(notificationHref(item('a', false, { trip_id: '../x?y' }), 'https://x.test/') === null, 'a malformed trip id never becomes a link');
ok(notificationHref(item('a', false, { request_id: 'javascript:1' }), 'https://x.test/') === `https://x.test/trip-funds/?trip=${T}&tab=requests`, 'a malformed request id is dropped, not put in the address');

// count and change events
const state = { items: [item('a'), item('b'), item('c', true)] };
const api = fakeApi(state), feed = createNotificationsFeed(api);
let events = 0; feed.onChange(() => events++);
ok(feed.unread === 0, 'nothing is unread before the first answer');
await feed.refreshCount();
ok(feed.unread === 2 && events === 1, 'the count call sets the unread total and tells listeners once');
await feed.refreshCount();
ok(events === 1 && api.calls.list === 0, 'an unchanged count tells nobody and never fetches the list');
state.items.push(item('d'));
await feed.refreshCount();
ok(feed.unread === 3 && events === 2, 'a notification arriving on the next poll raises the count at once');
await feed.load();
ok(feed.items.length === 4 && api.calls.list === 1, 'opening the inbox loads the rows with one call');

// mark read: immediate, persisted through the api
const p = feed.markRead(['a']);
ok(feed.unread === 2 && feed.items.find((n) => n.id === 'a').read, 'marking one read updates the screen before the server answers');
await p;
ok(feed.unread === 2 && api.calls.mark.length === 1 && state.items.find((n) => n.id === 'a').read, 'the read state is sent to the database');
await feed.markRead(null);
ok(feed.unread === 0 && feed.items.every((n) => n.read), 'mark all read clears the indicator');
state.markFail = true; state.items.push(item('e')); await feed.load();
ok(feed.unread === 1, 'a new unread row after reading all');
await feed.markRead(['e']);
ok(feed.unread === 1 && !feed.items.find((n) => n.id === 'e').read, 'a failed mark-read puts the unread state back instead of lying');
state.markFail = false;

// failures
const bad = createNotificationsFeed(fakeApi({ items: [], fail: 'network down' }));
await bad.refreshCount();
ok(bad.unread === 0, 'a failed count leaves the indicator as it was and does not throw');
await assert.rejects(() => bad.load(), /network down/); ok(true, 'a failed list load is reported to the inbox');
const old = fakeApi({ items: [], fail: 'Could not find the function public.unread_notification_count in the schema cache' });
const oldFeed = createNotificationsFeed(old);
await oldFeed.refreshCount(); await oldFeed.refreshCount(); await oldFeed.load();
ok(old.calls.unread === 1 && old.calls.list === 0 && oldFeed.unread === 0, 'a database without the functions is asked once, then treated as having none');
feed.reset();
ok(feed.unread === 0 && feed.items.length === 0, 'signing out or switching account clears everything');
console.log(`\n${checks} passed, 0 failed`);
