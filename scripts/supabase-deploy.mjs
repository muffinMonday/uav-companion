// Checks for the manual Supabase deployment workflow (.github/workflows/deploy-supabase.yml). No secrets, no network, no dependencies: it only reads the request
// (environment variables set from the workflow inputs) and the text the Supabase CLI printed, and exits non-zero with a plain message when something is not as reviewed.
//   node scripts/supabase-deploy.mjs validate              checks OPERATION, EXPECTED_MIGRATIONS, FUNCTIONS, CONFIRM, SUPABASE_PROJECT_REF
//   node scripts/supabase-deploy.mjs pending <dry-run.txt>  prints the migrations the dry run lists as pending
//   node scripts/supabase-deploy.mjs compare <dry-run.txt>  pending must equal EXPECTED_MIGRATIONS exactly, or it fails (nothing applied)
//   node scripts/supabase-deploy.mjs up-to-date <dry-run.txt>  after an apply: the dry run must list nothing pending
//   node scripts/supabase-deploy.mjs functions              prints the validated function folders to deploy, one per line
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const OPERATIONS = Object.freeze(['check', 'apply-migrations', 'deploy-functions']);
export const CONFIRM_PHRASE = 'APPLY-REVIEWED-PRODUCTION-CHANGES';
const VERSION = /^\d{14}$/;
const FUNCTION_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PROJECT_REF = /^[a-z]{20}$/;
const MAX_FUNCTIONS = 10;

/** A list typed by a person: commas or spaces between tokens; blanks dropped. */
export function parseList(text) {
  return String(text ?? '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Checks the request. Returns the errors (plain sentences, no values beyond the names the reviewer typed) and the normalised request.
 * @param {Record<string,string|undefined>} env  OPERATION, EXPECTED_MIGRATIONS, FUNCTIONS, CONFIRM, SUPABASE_PROJECT_REF
 * @param {{ migrationVersions: string[], functionDirs: string[] }} local  versions of the files in supabase/migrations and the folders in supabase/functions
 */
export function validateRequest(env, { migrationVersions, functionDirs }) {
  const errors = [];
  const operation = (env.OPERATION ?? '').trim();
  if (!OPERATIONS.includes(operation)) errors.push(`OPERATION must be one of ${OPERATIONS.join(', ')}.`);

  const ref = (env.SUPABASE_PROJECT_REF ?? '').trim();
  if (!PROJECT_REF.test(ref)) errors.push('SUPABASE_PROJECT_REF (a repository or environment variable) must be the 20-letter project reference.');

  const expected = parseList(env.EXPECTED_MIGRATIONS);
  for (const v of expected) if (!VERSION.test(v)) errors.push(`expected_migrations: "${v}" is not a migration version (14 digits, the file name prefix).`);
  if (new Set(expected).size !== expected.length) errors.push('expected_migrations lists the same version twice.');
  const known = new Set(migrationVersions);
  for (const v of expected) if (VERSION.test(v) && !known.has(v)) errors.push(`expected_migrations: ${v} has no file in supabase/migrations.`);
  if (operation === 'apply-migrations' && expected.length === 0) errors.push('apply-migrations needs expected_migrations: the versions you reviewed, comma-separated.');

  const functions = parseList(env.FUNCTIONS);
  const dirs = new Set(functionDirs.filter((d) => !d.startsWith('_')));
  for (const f of functions) {
    if (!FUNCTION_NAME.test(f)) errors.push(`functions: "${f}" is not a function folder name.`);
    else if (!dirs.has(f)) errors.push(`functions: ${f} has no folder in supabase/functions.`);
  }
  if (new Set(functions).size !== functions.length) errors.push('functions lists the same function twice.');
  if (functions.length > MAX_FUNCTIONS) errors.push(`functions: at most ${MAX_FUNCTIONS} per run.`);
  if (operation === 'deploy-functions' && functions.length === 0) errors.push('deploy-functions needs functions: the folder names to deploy, comma-separated.');

  const writes = operation === 'apply-migrations' || operation === 'deploy-functions';
  if (writes && (env.CONFIRM ?? '') !== CONFIRM_PHRASE) errors.push(`${operation} needs confirm to be exactly ${CONFIRM_PHRASE}.`);

  return { errors, request: { operation, ref, expected: [...expected].sort(), functions } };
}

/** Versions the dry run lists as pending: every `<14 digits>_<name>.sql` in its text (the CLI lists only pending files). */
export function pendingFromDryRun(text) {
  const found = new Set();
  for (const m of String(text ?? '').matchAll(/(\d{14})_[^\s'"`]*?\.sql\b/g)) found.add(m[1]);
  return [...found].sort();
}

/** After an apply the dry run must show nothing pending. */
export function isUpToDate(text) {
  return pendingFromDryRun(text).length === 0 && /up to date/i.test(String(text ?? ''));
}

/** Compares what the dry run would apply with what the reviewer expected. Exact match or a failure. */
export function compareExpected(pending, expected) {
  const want = new Set(expected);
  const have = new Set(pending);
  const unexpected = pending.filter((v) => !want.has(v));
  const missing = expected.filter((v) => !have.has(v));
  return { ok: unexpected.length === 0 && missing.length === 0 && pending.length > 0, unexpected, missing };
}

function readLocal(root) {
  const migrationsDir = path.join(root, 'supabase', 'migrations');
  const functionsDir = path.join(root, 'supabase', 'functions');
  const migrationVersions = fs.existsSync(migrationsDir)
    ? fs.readdirSync(migrationsDir).map((f) => /^(\d{14})_.+\.sql$/.exec(f)?.[1]).filter(Boolean)
    : [];
  const functionDirs = fs.existsSync(functionsDir)
    ? fs.readdirSync(functionsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
    : [];
  return { migrationVersions, functionDirs };
}

function main(argv, env, root) {
  const [cmd, file] = argv;
  const say = (...l) => console.log(l.join(' '));
  const fail = (lines) => { for (const l of lines) console.error('  - ' + l); return 1; };
  const summary = (lines) => { if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n'); };

  if (cmd === 'validate') {
    const { errors, request } = validateRequest(env, readLocal(root));
    if (errors.length) { console.error('Request refused:'); return fail(errors); }
    say(`Request accepted: operation ${request.operation}`);
    if (request.expected.length) say(`expected pending migrations: ${request.expected.join(', ')}`);
    if (request.functions.length) say(`functions: ${request.functions.join(', ')}`);
    summary([`### Supabase request`, `- operation: \`${request.operation}\``, `- expected migrations: ${request.expected.join(', ') || 'none'}`, `- functions: ${request.functions.join(', ') || 'none'}`]);
    return 0;
  }
  if (cmd === 'functions') {
    const { errors, request } = validateRequest(env, readLocal(root));
    if (errors.length) return fail(errors);
    for (const f of request.functions) say(f);
    return 0;
  }
  if (cmd === 'pending' || cmd === 'compare' || cmd === 'up-to-date') {
    if (!file) return fail([`${cmd} needs the dry-run output file`]);
    const text = fs.readFileSync(file, 'utf8');
    const pending = pendingFromDryRun(text);
    if (cmd === 'pending') {
      say(pending.length ? `pending: ${pending.join(', ')}` : 'pending: none');
      summary([`- pending migrations on production (dry run): ${pending.join(', ') || 'none'}`]);
      return 0;
    }
    if (cmd === 'up-to-date') {
      if (isUpToDate(text)) { say('Production is up to date: nothing is pending.'); return 0; }
      return fail(['after the apply the dry run still reports pending migrations or no "up to date" line. Investigate before doing anything else.']);
    }
    const expected = validateRequest(env, readLocal(root)).request.expected;
    const r = compareExpected(pending, expected);
    say(`pending on production: ${pending.join(', ') || 'none'}`);
    say(`expected by the reviewer: ${expected.join(', ') || 'none'}`);
    if (r.ok) { say('Match: the pending list equals the reviewed list. Nothing has been applied yet.'); return 0; }
    return fail([
      ...(r.unexpected.length ? [`pending but NOT reviewed: ${r.unexpected.join(', ')}`] : []),
      ...(r.missing.length ? [`reviewed but NOT pending: ${r.missing.join(', ')}`] : []),
      ...(pending.length === 0 ? ['nothing is pending, so there is nothing to apply; re-check the expected list'] : []),
      'Nothing was applied. Correct the expected_migrations input or the migrations, then run again.',
    ]);
  }
  console.error('usage: node scripts/supabase-deploy.mjs validate | functions | pending <file> | compare <file> | up-to-date <file>');
  return 2;
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMain) process.exitCode = main(process.argv.slice(2), process.env, path.resolve(import.meta.dirname, '..'));
