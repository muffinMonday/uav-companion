// Trip Funds: the pure helpers (money parsing and formatting, and the preview of how an expense will be split).
// The database is the authority: it recomputes every share (supabase/migrations/20261129120000_trip_funds_expenses.sql, tf_split) and refuses what does
// not add up. This module only lets the form show the person what will be asked of the server, with the same rounding, and is tested against it.
// Money is a whole number of minor units (cents); nothing here uses floating point for an amount.

/** The currencies the database accepts (all have two decimals). Keep in step with the check on trip_funds.currency. */
export const CURRENCIES = ['SGD', 'USD', 'EUR', 'GBP', 'AUD', 'CAD', 'NZD', 'MYR', 'CNY', 'HKD', 'CHF'];
export const MAX_MINOR = 10000000000;

/** "12", "12.5", "12.50" -> 1200, 1250, 1250. Anything else (sign, exponent, more than two decimals, empty) -> NaN. */
export function parseAmount(text) {
  const t = String(text ?? '').trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(t)) return NaN;
  const [whole, frac = ''] = t.split('.');
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2));
}

/** 123456 -> "SGD 1,234.56"; negative -> "−SGD 12.34". The currency is always shown. */
export function formatMinor(minor, currency) {
  if (!Number.isInteger(minor)) return '—';
  const abs = Math.abs(minor), whole = Math.trunc(abs / 100), cents = String(abs % 100).padStart(2, '0');
  return `${minor < 0 ? '−' : ''}${currency} ${String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents}`;
}

/** 1250 -> "12.50" (for filling an input). */
export const minorToInput = (minor) => (Number.isInteger(minor) && minor >= 0 ? `${Math.trunc(minor / 100)}.${String(minor % 100).padStart(2, '0')}` : '');

const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * How the database splits `amount` over `items` ([{ id, amount? , weight? }]):
 *  - 'equal': everyone the same; the leftover minor units go one each to the lowest ids;
 *  - 'manual': the given amounts, which must add up to the expense;
 *  - 'weights': in proportion to the weights, leftovers by largest fractional remainder, then lowest id.
 * Returns { ok: true, shares: Map(id -> minor) } (zero shares omitted) or { ok: false, error }.
 */
export function splitExpense(amount, mode, items) {
  if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_MINOR) return { ok: false, error: 'Enter an amount above zero.' };
  if (!Array.isArray(items) || items.length < 1) return { ok: false, error: 'Choose who shares the expense.' };
  if (items.length > 10) return { ok: false, error: 'Choose at most 10 people.' };
  const shares = new Map();
  if (mode === 'equal') {
    const ids = items.map((i) => i.id).sort(byId), base = Math.floor(amount / ids.length), extra = amount % ids.length;
    ids.forEach((id, k) => { const v = base + (k < extra ? 1 : 0); if (v > 0) shares.set(id, v); });
    return { ok: true, shares };
  }
  if (mode === 'manual') {
    let sum = 0;
    for (const i of items) {
      if (!Number.isInteger(i.amount) || i.amount < 0) return { ok: false, error: 'Each amount must be zero or more, with at most two decimals.' };
      sum += i.amount;
    }
    if (sum !== amount) return { ok: false, error: 'The shares must add up to the expense exactly.' };
    for (const i of items) if (i.amount > 0) shares.set(i.id, i.amount);
    return { ok: true, shares };
  }
  if (mode === 'weights') {
    const w = items.filter((i) => Number.isInteger(i.weight) && i.weight > 0 && i.weight < 1000000);
    if (items.some((i) => !Number.isInteger(i.weight) || i.weight < 0 || i.weight >= 1000000)) return { ok: false, error: 'Each weight must be a whole number below 1,000,000.' };
    if (!w.length) return { ok: false, error: 'Give at least one person a share above zero.' };
    const total = w.reduce((a, i) => a + BigInt(i.weight), 0n), amt = BigInt(amount);
    const base = w.map((i) => { const num = amt * BigInt(i.weight); const fl = num / total; return { id: i.id, fl, rem: num - fl * total }; });
    let left = amt - base.reduce((a, b) => a + b.fl, 0n);
    for (const b of [...base].sort((a, c) => (a.rem === c.rem ? byId(a.id, c.id) : a.rem > c.rem ? -1 : 1))) { if (left > 0n) { b.fl += 1n; left -= 1n; } }
    for (const b of base) if (b.fl > 0n) shares.set(b.id, Number(b.fl));
    return { ok: true, shares };
  }
  return { ok: false, error: 'Choose how to split the expense.' };
}

/**
 * Moves one slider to `value` (0 to 100, whole numbers) and spreads the rest over the other included people in proportion to what they had,
 * so the weights always add up to 100. `weights` is an array, `included` a parallel array of booleans. Returns a new array.
 */
export function redistribute(weights, included, index, value) {
  const out = weights.slice(), others = out.map((_, j) => j).filter((j) => j !== index && included[j]);
  const v = others.length ? Math.max(0, Math.min(100, Math.round(value))) : 100;
  out[index] = v;
  const old = others.reduce((s, j) => s + weights[j], 0), remaining = 100 - v;
  let used = 0;
  others.forEach((j, k) => {
    const next = k === others.length - 1 ? remaining - used : Math.floor(old ? (remaining * weights[j]) / old : remaining / others.length);
    out[j] = next; used += next;
  });
  return out;
}

/** Equal weights over the included people, adding up to 100 (the first ones take the remainder). */
export function evenWeights(included) {
  const ids = included.map((x, i) => (x ? i : -1)).filter((i) => i >= 0), out = included.map(() => 0);
  ids.forEach((i, k) => { out[i] = Math.floor(100 / ids.length) + (k < 100 % ids.length ? 1 : 0); });
  return out;
}

/** Checks an expense form. Returns '' when it can be sent, otherwise the first problem in plain words. `cash` is the pool's balance in minor units. */
export function expenseProblem({ description, amount, split, cash }) {
  if (!String(description ?? '').trim()) return 'Describe the expense.';
  if (String(description).length > 120) return 'Keep the description to 120 characters.';
  if (!Number.isInteger(amount) || amount <= 0) return 'Enter an amount above zero, with at most two decimals.';
  if (amount > MAX_MINOR) return 'That amount is too large.';
  if (!split.ok) return split.error;
  if (Number.isInteger(cash) && amount > cash) return 'The fund does not hold that much.';
  return '';
}

/** What the person may do, from the summary the server returned (the server enforces all of it again). */
export function abilities(summary) {
  const f = summary?.fund;
  if (!f) return { canEnable: !!summary?.is_owner, canRequest: false, canManage: false, canAdmin: false, active: false };
  const active = f.state === 'active';
  return { canEnable: false, active, canRequest: active, canManage: active && (!!f.is_manager || !!f.is_owner), canAdmin: active && !!f.is_owner };
}

/** A fresh idempotency key: one per attempt at an action, reused when the same attempt is retried. */
export const newKey = () => globalThis.crypto.randomUUID();

/**
 * The per-member balance chart (phase 7): one common scale for every member, with the zero line placed where it belongs between the most negative and
 * the most positive balance (all balances positive: zero at the left edge; all negative: at the right; mixed: in between). Everything is a percentage
 * of the track width. `members` are the server's summary members; nothing is recalculated here, only drawn. A non-zero balance never draws narrower
 * than `MIN_BAR` so a few cents next to a large balance stays visible.
 * Returns { zeroPct, bars: [{ id, name, net, side: 'pos' | 'neg' | 'zero', leftPct, widthPct }] } in the order given.
 */
export const MIN_BAR = 1.5;
export function balanceBars(members) {
  const list = Array.isArray(members) ? members : [];
  const pos = Math.max(0, ...list.map((m) => (Number.isInteger(m.net_minor) ? m.net_minor : 0)));
  const neg = Math.max(0, ...list.map((m) => (Number.isInteger(m.net_minor) ? -m.net_minor : 0)));
  const range = pos + neg;
  const zeroPct = range === 0 ? 50 : (neg / range) * 100;
  const bars = list.map((m) => {
    const net = Number.isInteger(m.net_minor) ? m.net_minor : 0;
    if (net === 0 || range === 0) return { id: m.participant_id, name: m.name, net, side: 'zero', leftPct: zeroPct, widthPct: 0 };
    const w = Math.max(MIN_BAR, (Math.abs(net) / range) * 100);
    return { id: m.participant_id, name: m.name, net, side: net > 0 ? 'pos' : 'neg', leftPct: net > 0 ? zeroPct : Math.max(0, zeroPct - w), widthPct: w };
  });
  return { zeroPct, bars };
}

export const EVERYONE = '__everyone__';

/**
 * What "Everyone in party" will ask for (phase 7), for the preview before sending. `amount` is PER MEMBER, never divided. Recipients are the joined
 * members, without the manager unless `includeManager`. Members in `openIds` (they already have an open request from the manager) are skipped by the
 * server, so they are listed apart and not counted in the total. The server decides the real recipients again; this only shows what to expect.
 * Returns { recipients, asked, skipped, perMember, aggregate }.
 */
export function batchPlan({ members, amount, includeManager = false, openIds = [] }) {
  const open = new Set(openIds);
  const recipients = (members ?? []).filter((m) => m.joined && (includeManager || !m.is_manager));
  const skipped = recipients.filter((m) => open.has(m.participant_id));
  const asked = recipients.filter((m) => !open.has(m.participant_id));
  const perMember = Number.isInteger(amount) && amount > 0 ? amount : 0;
  return { recipients, asked, skipped, perMember, aggregate: perMember * asked.length };
}
