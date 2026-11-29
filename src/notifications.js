// Stored notifications (supabase/migrations/20261130120000_notifications.sql): the unread count behind the dot on the Activity bell and the rows
// the Activity inbox lists. The database is the only store; this holds the last answer so the bell and the inbox can paint without asking again.
// The count is fetched by the existing friends poll (no timer of its own); the list only when the inbox is opened. Marking read updates the
// screen at once and tells the database; a failure puts the server's numbers back. An old database without these functions is treated as "none".
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The Trip Funds window for a notification's trip and request, or null when it is stale or malformed (the row is then shown without a link). */
export function notificationHref(item, base = (typeof document === 'undefined' ? 'http://localhost/' : document.baseURI)) {
  if (!item?.available || !ID.test(item.trip_id ?? '')) return null;
  const q = new URLSearchParams({ trip: item.trip_id, tab: 'requests' });
  if (ID.test(item.request_id ?? '')) q.set('request', item.request_id);
  return new URL(`trip-funds/?${q}`, base).href;
}

export function createNotificationsApi(client) {
  const rpc = async (fn, args) => { const { data, error } = await client.rpc(fn, args); if (error) throw new Error(error.message); return data; };
  return {
    unread: () => rpc('unread_notification_count'),
    list: (limit = 30) => rpc('list_notifications', { p_limit: limit }),
    markRead: (ids) => rpc('mark_notifications_read', { p_ids: ids ?? null }),
  };
}

export function createNotificationsFeed(api) {
  let unread = 0, items = [], off = false;
  const listeners = new Set();
  const emit = () => { for (const f of listeners) { try { f(); } catch { /* one listener must not stop the others */ } } };
  const missing = (e) => /could not find the function|does not exist|schema cache/i.test(e?.message ?? '');
  const set = (n) => { n = Math.max(0, Number(n) || 0); if (n !== unread) { unread = n; emit(); } };
  return {
    get unread() { return unread; },
    get items() { return items; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** One cheap call: the unread total. Never throws; called from the friends poll. */
    async refreshCount() {
      if (off) return;
      try { set(await api.unread()); } catch (e) { if (missing(e)) off = true; }
    },
    /** The rows, newest first (also refreshes the count). Throws on a network error so the inbox can say so. */
    async load() {
      if (off) return;
      try { const r = await api.list(); items = Array.isArray(r?.items) ? r.items : []; unread = Math.max(0, Number(r?.unread) || 0); emit(); }
      catch (e) { if (missing(e)) { off = true; return; } throw e; }
    },
    async markRead(ids) {
      const want = ids ? new Set(ids) : null;
      const prev = { unread, items };
      const newlyRead = items.filter((n) => !n.read && (!want || want.has(n.id))).length;
      items = items.map((n) => (!want || want.has(n.id) ? { ...n, read: true } : n));
      unread = want ? Math.max(0, unread - newlyRead) : 0;
      emit();
      try { set(await api.markRead(ids ?? null)); } catch { unread = prev.unread; items = prev.items; emit(); }
    },
    /** Signed out or a different account: nothing of the last one stays on screen. */
    reset() { unread = 0; items = []; emit(); },
  };
}
