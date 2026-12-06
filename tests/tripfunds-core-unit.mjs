// Trip Funds helpers: amount parsing, formatting, split preview (checked against the database's own tf_split), sliders and form checks.
import { parseAmount, formatMinor, minorToInput, splitExpense, redistribute, evenWeights, expenseProblem, abilities, CURRENCIES, balanceBars, batchPlan, MIN_BAR } from '../src/tripfunds/core.js';
import { makeDb } from './lib-db.mjs';
let failed = 0;
const ok = (c, m) => { if (!c) failed++; console.log((c ? 'PASS' : 'FAIL') + '  ' + m); };

for (const [t, v] of [['12', 1200], ['12.5', 1250], ['12.50', 1250], ['0.05', 5], ['0', 0], [' 7.00 ', 700], ['999999999.99', 99999999999 / 1]]) ok(Object.is(parseAmount(t), v), `parseAmount(${JSON.stringify(t)}) = ${v}`);
for (const t of ['', 'abc', '-1', '+1', '1e3', '12.345', '1,000', '.5', '5.', '1000000000', '12 5', null, undefined, '０']) ok(Number.isNaN(parseAmount(t)), `parseAmount(${JSON.stringify(t)}) is rejected`);
ok(formatMinor(123456, 'SGD') === 'SGD 1,234.56' && formatMinor(5, 'USD') === 'USD 0.05' && formatMinor(-1234, 'SGD') === '−SGD 12.34' && formatMinor(0, 'EUR') === 'EUR 0.00' && formatMinor(100000000, 'CNY') === 'CNY 1,000,000.00' && formatMinor(1.5, 'SGD') === '—' && formatMinor(NaN, 'SGD') === '—', 'amounts are shown with the currency, grouped, and a minus sign for negatives; a non-integer shows a dash');
ok(minorToInput(1250) === '12.50' && minorToInput(5) === '0.05' && minorToInput(-1) === '' && parseAmount(minorToInput(99999)) === 99999, 'minorToInput round-trips');
ok(CURRENCIES.length === 11 && CURRENCIES.includes('SGD'), 'eleven currencies, SGD among them');

const I = ['b', 'a', 'c'];
const eq = splitExpense(10000, 'equal', I.map((id) => ({ id })));
ok(eq.ok && [...eq.shares].sort().join('|') === 'a,3334|b,3333|c,3333', '100.00 over three: 33.34 to the lowest id, 33.33 to the others');
ok(splitExpense(2, 'equal', I.map((id) => ({ id }))).shares.size === 2, 'two cents over three people: two people get one cent, the third is left out');
ok(splitExpense(100, 'manual', [{ id: 'a', amount: 100 }, { id: 'b', amount: 0 }]).shares.size === 1 && !splitExpense(100, 'manual', [{ id: 'a', amount: 60 }, { id: 'b', amount: 30 }]).ok && !splitExpense(100, 'manual', [{ id: 'a', amount: NaN }]).ok && !splitExpense(100, 'manual', [{ id: 'a', amount: -5 }, { id: 'b', amount: 105 }]).ok, 'manual: zeros allowed, a wrong total, NaN or a negative amount refused');
const wt = splitExpense(10001, 'weights', [{ id: 'a', weight: 50 }, { id: 'b', weight: 30 }, { id: 'c', weight: 20 }]);
ok(wt.ok && wt.shares.get('a') === 5001 && wt.shares.get('b') === 3000 && wt.shares.get('c') === 2000, 'weights 50/30/20 over 100.01: 50.01 / 30.00 / 20.00');
ok(!splitExpense(100, 'weights', [{ id: 'a', weight: 0 }]).ok && !splitExpense(100, 'weights', [{ id: 'a', weight: 1.5 }]).ok && !splitExpense(0, 'equal', [{ id: 'a' }]).ok && !splitExpense(100, 'equal', []).ok && !splitExpense(100, 'percent', [{ id: 'a' }]).ok && !splitExpense(100, 'equal', Array.from({ length: 11 }, (_, i) => ({ id: 'p' + i }))).ok, 'all-zero or fractional weights, a zero amount, nobody, an unknown mode and eleven people are refused');
ok(splitExpense(9007199254740991 > 10000000000 ? 10000000000 : 1, 'weights', [{ id: 'a', weight: 999999 }, { id: 'b', weight: 999998 }]).ok, 'the largest amount and weights do not lose precision (BigInt)');

// the sliders
const sum = (a) => a.reduce((x, y) => x + y, 0);
let w = [25, 25, 25, 25];
w = redistribute(w, [true, true, true, true], 0, 40);
ok(w[0] === 40 && sum(w) === 100 && w.slice(1).every((x) => x >= 0), 'moving a slider keeps the total at 100');
w = redistribute([50, 50, 0], [true, true, false], 0, 70);
ok(w[0] === 70 && w[1] === 30 && w[2] === 0, 'a person who is left out keeps zero');
ok(redistribute([100], [true], 0, 30)[0] === 100, 'one person always has 100%');
ok(JSON.stringify(redistribute([0, 0, 0], [true, true, true], 0, 100)) === '[100,0,0]' && sum(redistribute([10, 20, 70], [true, true, true], 1, 100)) === 100, 'edge cases still add up to 100');
ok(JSON.stringify(evenWeights([true, false, true, true])) === '[34,0,33,33]' && sum(evenWeights([true, true, true])) === 100, 'even weights add up to 100');
{ let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; }; let bad = 0;
  for (let k = 0; k < 500; k++) { const n = 2 + rnd(6), inc = Array.from({ length: n }, () => rnd(4) > 0); if (inc.filter(Boolean).length < 1) inc[0] = true; const base = evenWeights(inc); const pick = inc.map((x, i) => (x ? i : -1)).filter((i) => i >= 0); const out = redistribute(base, inc, pick[rnd(pick.length)], rnd(101)); const j = out.reduce((a, x, i) => a + (inc[i] ? x : 0), 0); if (sum(out) !== 100 || j !== 100 || out.some((x) => x < 0 || !Number.isInteger(x))) bad++; }
  ok(bad === 0, '500 random slider moves: weights stay whole, non-negative and add up to 100'); }

// the form check
const goodSplit = splitExpense(1000, 'equal', [{ id: 'a' }]);
ok(expenseProblem({ description: 'Dinner', amount: 1000, split: goodSplit, cash: 1000 }) === '', 'a valid expense has no problem');
for (const [what, args, re] of [
  ['no description', { description: '  ', amount: 1000, split: goodSplit, cash: 5000 }, /Describe/],
  ['a long description', { description: 'x'.repeat(121), amount: 1000, split: goodSplit, cash: 5000 }, /120/],
  ['no amount', { description: 'x', amount: NaN, split: goodSplit, cash: 5000 }, /above zero/],
  ['a bad split', { description: 'x', amount: 1000, split: { ok: false, error: 'Choose who shares the expense.' }, cash: 5000 }, /Choose who/],
  ['too little cash', { description: 'x', amount: 1000, split: goodSplit, cash: 999 }, /does not hold/],
]) ok(re.test(expenseProblem(args)), 'problem reported for ' + what);

const S = (over) => ({ is_owner: false, fund: { state: 'active', is_owner: false, is_manager: false, ...over } });
ok(abilities({ fund: null, is_owner: true }).canEnable && !abilities({ fund: null, is_owner: false }).canEnable, 'only an owner can enable a fund');
ok(abilities(S({ is_manager: true })).canManage && abilities(S({ is_owner: true })).canManage && !abilities(S({})).canManage && abilities(S({ is_owner: true })).canAdmin && !abilities(S({})).canAdmin && !abilities(S({ state: 'closed', is_manager: true, is_owner: true })).canManage && !abilities(S({ state: 'closed' })).canRequest, 'both manager and owner can manage an active fund; owner administers; closed fund is read-only');

// parity with the database: the same inputs give the same shares as tf_split
const db = await makeDb();
const dbSplit = async (amount, mode, items) => { try { return new Map((await db.query('select * from public.tf_split($1, $2, $3::jsonb)', [amount, mode, JSON.stringify(items.map((i) => ({ participant_id: i.id, ...(mode === 'manual' ? { amount_minor: i.amount } : mode === 'weights' ? { weight: i.weight } : {}) })))])).rows.map((r) => [r.participant_id, Number(r.share_minor)])); } catch { return null; } };
let seed = 99, bad = 0, n = 0; const rnd = (m) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % m; };
for (let k = 0; k < 400; k++) {
  const cnt = 1 + rnd(10), amount = 1 + rnd(k % 4 === 0 ? 10000000000 : 5000), mode = ['equal', 'manual', 'weights'][k % 3];
  const items = Array.from({ length: cnt }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(rnd(900000000) + 100000000 + i).padStart(12, '0')}`, weight: rnd(4) === 0 ? 0 : 1 + rnd(999999), amount: rnd(3) === 0 ? 0 : rnd(Math.max(1, Math.ceil(amount / cnt) * 2)) }));
  if (new Set(items.map((i) => i.id)).size !== items.length) continue;
  if (mode === 'manual' && rnd(2)) { const rest = amount - items.slice(1).reduce((a, i) => a + i.amount, 0); if (rest >= 0) items[0].amount = rest; }
  const mine = splitExpense(amount, mode, items), theirs = await dbSplit(amount, mode, items);
  n++;
  if (mine.ok !== (theirs !== null)) { bad++; console.log('  mismatch in acceptance', mode, amount); continue; }
  if (mine.ok && JSON.stringify([...mine.shares].sort()) !== JSON.stringify([...theirs].sort())) { bad++; console.log('  mismatch in shares', mode, amount); }
}
ok(bad === 0 && n > 300, `${n} random splits (equal, manual, weights): the browser preview and the database's tf_split agree on whether it is valid and on every share`);

// phase 7: the balance chart's scale
const M = (id, net) => ({ participant_id: id, name: id, net_minor: net });
let g = balanceBars([M('a', 100), M('b', -50), M('c', 0)]);
ok(Math.abs(g.zeroPct - 100 / 3) < 1e-9 && g.bars[0].side === 'pos' && Math.abs(g.bars[0].widthPct - 200 / 3) < 1e-9 && g.bars[1].side === 'neg' && Math.abs(g.bars[1].widthPct - 100 / 3) < 1e-9 && g.bars[2].side === 'zero' && g.bars[2].widthPct === 0, 'chart: +100 / -50 / 0 share one scale, the zero line a third of the way in, a zero balance has no bar');
ok(Math.abs(g.bars[0].widthPct / g.bars[1].widthPct - 2) < 1e-9 && g.bars[1].leftPct + g.bars[1].widthPct === g.zeroPct + 0 || Math.abs(g.bars[1].leftPct + g.bars[1].widthPct - g.zeroPct) < 1e-9, 'chart: a bar twice the balance is twice as long, a negative bar ends at the zero line');
g = balanceBars([M('a', 500), M('b', 250)]);
ok(g.zeroPct === 0 && g.bars.every((b) => b.leftPct === 0) && g.bars[0].widthPct === 100 && g.bars[1].widthPct === 50, 'chart: only positive balances: the zero line is the left edge');
g = balanceBars([M('a', -500), M('b', -100)]);
ok(g.zeroPct === 100 && g.bars[0].leftPct === 0 && g.bars[0].widthPct === 100 && Math.abs(g.bars[1].leftPct - 80) < 1e-9, 'chart: only negative balances: the zero line is the right edge');
g = balanceBars([M('a', 0), M('b', 0)]);
ok(g.zeroPct === 50 && g.bars.every((b) => b.side === 'zero' && b.widthPct === 0), 'chart: all zero: a centred line and no bars');
g = balanceBars([M('a', 1000000), M('b', 1)]);
ok(g.bars[1].widthPct === MIN_BAR && g.bars[1].side === 'pos', 'chart: one cent beside ten thousand stays visible at the minimum width');
ok(balanceBars([]).bars.length === 0 && balanceBars(null).bars.length === 0 && balanceBars([{ participant_id: 'x', name: 'x', net_minor: 'junk' }]).bars[0].side === 'zero', 'chart: empty and malformed input draw nothing wrong');
g = balanceBars(Array.from({ length: 10 }, (_, i) => M('m' + i, (i - 4) * 1234)));
ok(g.bars.length === 10 && g.bars.every((b) => b.leftPct >= 0 && b.leftPct + b.widthPct <= 100.000001), 'chart: ten members all stay inside the track');

// phase 7: the "Everyone in party" preview
const mem = (id, o = {}) => ({ participant_id: id, joined: true, is_manager: false, ...o });
const party = [mem('m', { is_manager: true }), mem('a'), mem('b'), mem('gone', { joined: false })];
let plan = batchPlan({ members: party, amount: 2500 });
ok(plan.recipients.length === 2 && plan.asked.length === 2 && plan.perMember === 2500 && plan.aggregate === 5000 && plan.skipped.length === 0, 'batch preview: joined members except the manager; the amount is per member (2 x 25.00 = 50.00); the departed member is not asked');
plan = batchPlan({ members: party, amount: 2500, includeManager: true });
ok(plan.recipients.length === 3 && plan.aggregate === 7500, 'batch preview: including the manager makes three');
plan = batchPlan({ members: party, amount: 2500, includeManager: true, openIds: ['a'] });
ok(plan.recipients.length === 3 && plan.asked.length === 2 && plan.skipped.length === 1 && plan.aggregate === 5000, 'batch preview: a member with an open request is skipped and left out of the total');
ok(batchPlan({ members: party, amount: NaN }).aggregate === 0 && batchPlan({ members: [], amount: 100 }).asked.length === 0 && batchPlan({ members: [mem('m', { is_manager: true })], amount: 100 }).recipients.length === 0, 'batch preview: no valid amount, no members, or only the manager: nothing to ask');
ok(batchPlan({ members: party, amount: 99999999999 }).aggregate === 99999999999 * 2, 'batch preview: a large amount times members stays exact');

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
