// scripts/supabase-deploy.mjs: the request checks and the dry-run comparison behind the manual Supabase workflow. Pure functions, no network, no CLI.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateRequest, pendingFromDryRun, isUpToDate, compareExpected, parseList, CONFIRM_PHRASE } from '../scripts/supabase-deploy.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', 'scripts', 'supabase-deploy.mjs');

const local = { migrationVersions: ['20261201100000', '20261202100000', '20261202110000'], functionDirs: ['marker-photo', 'marker-photo-upload', 'steam-sync', '_shared'] };
const REF = 'tgptrtcuaryyyfzhrffm';
const req = (o) => validateRequest({ SUPABASE_PROJECT_REF: REF, ...o }, local);

// ---- lists typed by a person
ok(JSON.stringify(parseList(' 20261202100000, 20261202110000 ,, ')) === '["20261202100000","20261202110000"]', 'lists: commas and spaces, blanks dropped');
ok(parseList(undefined).length === 0, 'lists: missing input is an empty list');

// ---- check (read-only): needs no confirm phrase
{
  const r = req({ OPERATION: 'check' });
  ok(r.errors.length === 0 && r.request.operation === 'check', 'check: accepted with no other input');
}

// ---- apply-migrations
{
  const r = req({ OPERATION: 'apply-migrations', EXPECTED_MIGRATIONS: '20261202110000, 20261202100000', CONFIRM: CONFIRM_PHRASE });
  ok(r.errors.length === 0 && JSON.stringify(r.request.expected) === '["20261202100000","20261202110000"]', 'apply: accepted with the reviewed versions and the phrase (sorted)');
  ok(req({ OPERATION: 'apply-migrations', EXPECTED_MIGRATIONS: '20261202100000', CONFIRM: '' }).errors.some((e) => /confirm/.test(e)), 'apply: refused without the confirm phrase');
  ok(req({ OPERATION: 'apply-migrations', EXPECTED_MIGRATIONS: '20261202100000', CONFIRM: 'apply-reviewed-production-changes' }).errors.length > 0, 'apply: the phrase is case-sensitive');
  ok(req({ OPERATION: 'apply-migrations', EXPECTED_MIGRATIONS: '', CONFIRM: CONFIRM_PHRASE }).errors.some((e) => /expected_migrations/.test(e)), 'apply: refused with no reviewed list (never "apply whatever is pending")');
  ok(req({ OPERATION: 'apply-migrations', EXPECTED_MIGRATIONS: '20261202100000 20261202100000', CONFIRM: CONFIRM_PHRASE }).errors.some((e) => /twice/.test(e)), 'apply: a duplicate version is refused');
  ok(req({ OPERATION: 'apply-migrations', EXPECTED_MIGRATIONS: '2026120210000', CONFIRM: CONFIRM_PHRASE }).errors.some((e) => /not a migration version/.test(e)), 'apply: a version that is not 14 digits is refused');
  ok(req({ OPERATION: 'apply-migrations', EXPECTED_MIGRATIONS: '20269999999999', CONFIRM: CONFIRM_PHRASE }).errors.some((e) => /no file in supabase\/migrations/.test(e)), 'apply: a version with no local file is refused');
  ok(req({ OPERATION: 'apply-migrations', EXPECTED_MIGRATIONS: '20261202100000; rm -rf /', CONFIRM: CONFIRM_PHRASE }).errors.length > 0, 'apply: shell-looking input is refused (only digits are versions)');
}

// ---- deploy-functions
{
  const r = req({ OPERATION: 'deploy-functions', FUNCTIONS: 'marker-photo, marker-photo-upload', CONFIRM: CONFIRM_PHRASE });
  ok(r.errors.length === 0 && JSON.stringify(r.request.functions) === '["marker-photo","marker-photo-upload"]', 'functions: accepted for existing folders');
  ok(req({ OPERATION: 'deploy-functions', FUNCTIONS: '_shared', CONFIRM: CONFIRM_PHRASE }).errors.length > 0, 'functions: the shared folder (underscore) is refused');
  ok(req({ OPERATION: 'deploy-functions', FUNCTIONS: 'nope', CONFIRM: CONFIRM_PHRASE }).errors.some((e) => /no folder/.test(e)), 'functions: an unknown folder is refused');
  ok(req({ OPERATION: 'deploy-functions', FUNCTIONS: '../etc', CONFIRM: CONFIRM_PHRASE }).errors.some((e) => /not a function folder name/.test(e)), 'functions: a path is refused');
  ok(req({ OPERATION: 'deploy-functions', FUNCTIONS: '', CONFIRM: CONFIRM_PHRASE }).errors.length > 0, 'functions: an empty list is refused');
  ok(req({ OPERATION: 'deploy-functions', FUNCTIONS: 'steam-sync', CONFIRM: '' }).errors.length > 0, 'functions: refused without the confirm phrase');
  const many = Array.from({ length: 11 }, (_, i) => `f${i}`).join(',');
  ok(req({ OPERATION: 'deploy-functions', FUNCTIONS: many, CONFIRM: CONFIRM_PHRASE }).errors.some((e) => /at most 10/.test(e)), 'functions: more than ten per run is refused');
}

// ---- operation and project
ok(req({ OPERATION: 'drop-everything', CONFIRM: CONFIRM_PHRASE }).errors.some((e) => /OPERATION must be one of/.test(e)), 'operation: an unknown value is refused');
ok(validateRequest({ OPERATION: 'check' }, local).errors.some((e) => /SUPABASE_PROJECT_REF/.test(e)), 'project: a missing project reference is refused');
ok(validateRequest({ OPERATION: 'check', SUPABASE_PROJECT_REF: 'https://tgptrtcuaryyyfzhrffm.supabase.co' }, local).errors.length > 0, 'project: a URL instead of the reference is refused');

// ---- reading the CLI's dry run
const DRY_PENDING = [
  'Connecting to remote database...',
  'Would push these migrations:',
  ' • 20261202100000_marker_photo_foundation.sql',
  ' • 20261202110000_marker_photo_pipeline.sql',
  '',
].join('\n');
const DRY_CLEAN = 'Connecting to remote database...\nRemote database is up to date.\n';
ok(JSON.stringify(pendingFromDryRun(DRY_PENDING)) === '["20261202100000","20261202110000"]', 'dry run: pending versions are read from the migration file names');
ok(pendingFromDryRun(DRY_CLEAN).length === 0, 'dry run: "up to date" lists nothing pending');
ok(pendingFromDryRun('\x1b[32m • 20261202100000_x.sql\x1b[0m').join() === '20261202100000', 'dry run: ANSI colour codes do not hide a version');
ok(pendingFromDryRun('error: connection refused 20261202100000 without a file name').length === 0, 'dry run: a bare number is not a pending migration');
ok(isUpToDate(DRY_CLEAN) && !isUpToDate(DRY_PENDING) && !isUpToDate('no output at all'), 'after the apply: only an explicit "up to date" with nothing pending passes');

// ---- comparison with the reviewed list: exact or nothing
{
  const exact = compareExpected(['20261202100000', '20261202110000'], ['20261202110000', '20261202100000']);
  ok(exact.ok, 'compare: the same set in any order passes');
  const extra = compareExpected(['20261202100000', '20261202110000'], ['20261202100000']);
  ok(!extra.ok && extra.unexpected.join() === '20261202110000', 'compare: a pending migration that was not reviewed fails and is named');
  const missing = compareExpected(['20261202100000'], ['20261202100000', '20261202110000']);
  ok(!missing.ok && missing.missing.join() === '20261202110000', 'compare: a reviewed migration that is not pending fails and is named');
  ok(!compareExpected([], []).ok, 'compare: nothing pending and nothing reviewed is not a match (nothing to do is an error in apply)');
}

// ---- command line: the same checks through the real entry point, with the CLI output in a file
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supa-deploy-test-'));
  try {
    const pendingFile = path.join(dir, 'pending.txt'); fs.writeFileSync(pendingFile, DRY_PENDING);
    const cleanFile = path.join(dir, 'clean.txt'); fs.writeFileSync(cleanFile, DRY_CLEAN);
    const run = (args, env) => {
      try { return { code: 0, out: execFileSync(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; }
      catch (e) { return { code: e.status, out: String(e.stdout ?? '') + String(e.stderr ?? '') }; }
    };
    const good = { SUPABASE_PROJECT_REF: REF, EXPECTED_MIGRATIONS: '20261202100000,20261202110000' };
    ok(run(['compare', pendingFile], good).code === 0, 'cli: compare passes when the reviewed list equals the pending list');
    const r1 = run(['compare', pendingFile], { SUPABASE_PROJECT_REF: REF, EXPECTED_MIGRATIONS: '20261202100000' });
    ok(r1.code === 1 && /NOT reviewed/.test(r1.out), 'cli: compare fails (exit 1) when more is pending than reviewed');
    ok(run(['compare', cleanFile], good).code === 1, 'cli: compare fails when the reviewed list names migrations that are not pending');
    ok(run(['up-to-date', cleanFile], {}).code === 0 && run(['up-to-date', pendingFile], {}).code === 1, 'cli: up-to-date passes on a clean dry run and fails on a pending one');
    const v = run(['validate'], { OPERATION: 'apply-migrations', SUPABASE_PROJECT_REF: REF, EXPECTED_MIGRATIONS: '20261202100000', CONFIRM: 'nope' });
    ok(v.code === 1 && /confirm/.test(v.out), 'cli: validate refuses a wrong confirm phrase with exit 1');
    const f = run(['functions'], { OPERATION: 'deploy-functions', SUPABASE_PROJECT_REF: REF, FUNCTIONS: 'steam-sync', CONFIRM: CONFIRM_PHRASE });
    ok(f.code === 0 && f.out.trim() === 'steam-sync', 'cli: functions prints the validated folder names, one per line');
    ok(run(['bogus'], {}).code === 2, 'cli: an unknown command exits 2');
    const sum = path.join(dir, 'summary.md');
    run(['validate'], { OPERATION: 'check', SUPABASE_PROJECT_REF: REF, GITHUB_STEP_SUMMARY: sum });
    ok(fs.existsSync(sum) && /operation: `check`/.test(fs.readFileSync(sum, 'utf8')), 'cli: the step summary records the operation (no keys)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
