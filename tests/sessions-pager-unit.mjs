// The paging logic of My sessions (src/sessions-pager.js): page numbers, keyset cursors, collapsed sections, stale answers, rows that vanish. No browser: a fake api stands in for the database.
import { pageInfo, createMinePager, MY_SECTIONS } from '../src/sessions-pager.js';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);

let i = pageInfo({ page: 0, total: 0, shown: 0 });
ok(i.pages === 1 && i.from === 0 && i.to === 0 && !i.hasPrev && !i.hasNext, 'no rows: page 1 of 1, nothing to go to');
i = pageInfo({ page: 0, total: 31, shown: 15 }); ok(i.pages === 3 && i.from === 1 && i.to === 15 && !i.hasPrev && i.hasNext, '31 rows: 3 pages, first shows 1-15');
i = pageInfo({ page: 2, total: 31, shown: 1 }); ok(i.from === 31 && i.to === 31 && i.hasPrev && !i.hasNext, 'last page shows 31-31');
ok(pageInfo({ page: 1, total: 30, shown: 15 }).hasNext === false && pageInfo({ page: 0, total: 30, shown: 15 }).hasNext === true, 'exactly 30 rows is two pages');
ok(MY_SECTIONS.cancelled.open === false && MY_SECTIONS.upcoming.open && MY_SECTIONS.awaiting.open && MY_SECTIONS.closed.open, 'only Cancelled starts collapsed');

// a fake database: rows per category in the order the server uses, keyset cursors
const mk = (id, k) => ({ id, startsAt: new Date(1e12 + k * 1000).toISOString() });
const data = { upcoming: Array.from({ length: 36 }, (_, k) => mk('u' + String(k).padStart(2, '0'), k)), awaiting: [], closed: [mk('c1', 0)], cancelled: [mk('x1', 0), mk('x2', 1)] };
const calls = []; let hold = null, fail = false;
const api = {
  async minePage(c, { limit, after }) {
    calls.push([c, limit, after?.id ?? null]);
    if (hold) await hold;
    if (fail) throw new Error('down');
    const all = [...data[c]].sort((x, y) => x.startsAt.localeCompare(y.startsAt) || x.id.localeCompare(y.id)), rest = after ? all.filter((r) => r.startsAt > after.startsAt || (r.startsAt === after.startsAt && r.id > after.id)) : all; // keyset, like the SQL
    return { sessions: rest.slice(0, limit), total: all.length };
  },
};
const pg = createMinePager({ api, onChange: () => {} });
const tick = () => new Promise((r) => setTimeout(r, 0));
pg.ensure(); await tick();
ok(pg.state('upcoming').sessions.length === 15 && pg.state('upcoming').total === 36 && pg.state('upcoming').status === 'ready', 'ensure loads the first page of an open section');
ok(calls.find((c) => c[0] === 'cancelled')[1] === 1 && pg.state('cancelled').status === 'peeked' && pg.state('cancelled').total === 2 && pg.state('cancelled').sessions.length === 0, 'a collapsed section asks for its count only (1 row) and shows none');
pg.next('upcoming'); await tick();
ok(pg.state('upcoming').page === 1 && pg.state('upcoming').sessions[0].id === 'u15' && calls.at(-1)[2] === 'u14', 'Next sends the last row of the previous page as the cursor');
pg.next('upcoming'); await tick();
ok(pg.state('upcoming').sessions.length === 6 && pg.state('upcoming').sessions[0].id === 'u30', 'the last page holds the remainder');
pg.next('upcoming'); await tick(); ok(pg.state('upcoming').page === 2, 'Next on the last page does nothing');
pg.prev('upcoming'); await tick(); pg.prev('upcoming'); await tick();
ok(pg.state('upcoming').page === 0 && pg.state('upcoming').sessions[0].id === 'u00' && calls.at(-1)[2] === null, 'Previous replays the stored cursor, back to the first page');
pg.prev('upcoming'); await tick(); ok(pg.state('upcoming').page === 0, 'Previous on the first page does nothing');
pg.next('upcoming'); await tick(); pg.prev('upcoming'); await tick();
const shown = pg.state('upcoming').sessions, lastShown = shown[shown.length - 1].id;
data.upcoming.unshift(mk('u-new', -5)); data.upcoming.splice(data.upcoming.findIndex((r) => r.id === lastShown) + 1, 0, mk('u-mid', 14.5)); // one row before the cursor, one right after it
pg.next('upcoming'); await tick();
const nextIds = pg.state('upcoming').sessions.map((r) => r.id);
ok(nextIds[0] === 'u-mid' && !shown.some((r) => nextIds.includes(r.id)) && nextIds[1] === 'u15', 'rows arriving around the cursor: the next page starts right after the last row shown, no duplicate and none skipped');
data.upcoming.shift(); data.upcoming.splice(data.upcoming.findIndex((r) => r.id === 'u-mid'), 1);

pg.toggle('cancelled'); await tick();
ok(pg.state('cancelled').open && pg.state('cancelled').sessions.length === 2, 'expanding a collapsed section loads its rows');
pg.toggle('cancelled'); ok(!pg.state('cancelled').open && pg.state('cancelled').sessions.length === 2, 'collapsing keeps what was loaded');
data.upcoming.push(mk('u99', 99)); pg.refresh(); await tick(); await tick();
ok(pg.state('upcoming').page === 1 && pg.state('upcoming').total === 37, 'refresh keeps the page and updates the total');
data.upcoming.length = 20; pg.refresh(); await tick(); await tick();
ok(pg.state('upcoming').page === 1 && pg.state('upcoming').sessions.length > 0 && pg.state('upcoming').total === 20, 'rows disappearing: the page shows what is left');
data.upcoming.length = 10; pg.refresh(); await tick(); await tick(); await tick();
ok(pg.state('upcoming').page === 0 && pg.state('upcoming').sessions.length === 10, 'if the page itself is gone it steps back to one that has rows');
pg.reset(); ok(pg.state('upcoming').status === 'idle' && pg.state('upcoming').page === 0, 'reset forgets everything');
fail = true; pg.ensure(); await tick(); ok(pg.state('upcoming').status === 'error', 'a failing call leaves an error state');
fail = false; pg.retry('upcoming'); await tick(); ok(pg.state('upcoming').status === 'ready', 'retry loads it');
let release; hold = new Promise((r) => { release = r; }); pg.reset(); pg.ensure(); pg.reset(); release(); hold = null; await tick(); await tick();
ok(pg.state('upcoming').status === 'idle', 'an answer that arrives after a reset is dropped');
