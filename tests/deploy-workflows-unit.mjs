// The deployment workflows (.github/workflows/deploy-frontend.yml, deploy-supabase.yml, ci-workflows.yml), checked as text: no YAML parser is installed,
// so each rule below is a line-level test of a property the owner asked for. Run by .github/workflows/ci-workflows.yml and tests/run.mjs.
// actionlint (the full syntax check) runs in ci-workflows.yml; it is not run here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const lines = (t) => t.split(/\r?\n/);
const FRONT = '.github/workflows/deploy-frontend.yml', SUPA = '.github/workflows/deploy-supabase.yml', CI = '.github/workflows/ci-workflows.yml';
const NEW = [FRONT, SUPA, CI];
const ALL_WF = fs.readdirSync(path.join(ROOT, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f)).map((f) => `.github/workflows/${f}`);

const texts = Object.fromEntries(NEW.map((f) => [f, read(f)]));
for (const f of NEW) ok(fs.existsSync(path.join(ROOT, f)), `${f} exists`);

// ---- every workflow (new and existing): safe triggers, least-privilege default, pinned actions
for (const f of ALL_WF) {
  const t = texts[f] ?? read(f);
  ok(!/^\s*pull_request_target\s*:/m.test(t), `${f}: no pull_request_target trigger (it runs with secrets for untrusted code)`);
  ok(/^permissions:\s*(\{\}|\n)/m.test(t) || /^permissions:\s*$/m.test(t), `${f}: top-level permissions are set (empty by default)`);
  for (const l of lines(t)) {
    const m = /^\s*(?:-\s*)?uses:\s*(\S+)/.exec(l);
    if (!m) continue;
    const pinned = /^[^@\s]+@[0-9a-f]{40}$/.test(m[1]) && /#\s*v\d/.test(l);
    const dockerPinned = /^docker:\/\/|^rhysd\/actionlint:/.test(m[1]);
    ok(pinned || dockerPinned, `${f}: "${m[1]}" is pinned to a full commit SHA with a version comment`);
  }
}

// ---- secrets: referenced only as an env value of a step or job, never in a run script, a with: input or a log line
for (const f of NEW) {
  const t = texts[f];
  for (const l of lines(t)) {
    if (!/secrets\./.test(l) || /^\s*#/.test(l)) continue; // comments may describe secrets
    const envValue = /^\s+[A-Z][A-Z0-9_]*:\s+\$\{\{\s*(vars\.[A-Z][A-Z0-9_]*\s*\|\|\s*)?secrets\.[A-Z][A-Z0-9_]*\s*\}\}\s*$/.test(l); // a repository variable may fall back to a secret of the same name (the public Supabase URL)
    ok(envValue, `${f}: a secret is passed only as an env value: ${l.trim()}`);
  }
  ok(!/\b(sb_secret_|sb_publishable_|eyJ[A-Za-z0-9_-]{20,})/.test(t), `${f}: no key-like literal is written into the workflow`);
  ok(!/echo[^\n]*\$\{\{\s*secrets\./.test(t) && !/cat[^\n]*secrets/.test(t), `${f}: no secret is echoed or printed`);
}

// ---- the frontend workflow
{
  const t = texts[FRONT];
  ok(/^on:\n\s+workflow_dispatch:\n\s+push:\n\s+branches: \[main\]/m.test(t), 'frontend: triggers are workflow_dispatch and push to main only (no pull_request)');
  ok(/vars\.FRONTEND_AUTO_DEPLOY == 'true'/.test(t) && /github\.event_name == 'workflow_dispatch' \|\| vars\.FRONTEND_AUTO_DEPLOY == 'true'/.test(t), 'frontend: a push deploys only when FRONTEND_AUTO_DEPLOY is exactly "true" (disabled otherwise)');
  ok(/environment:\n\s+name: production/.test(t), 'frontend: the job uses the production environment (required reviewers, secrets scoped there)');
  ok(/concurrency:\n\s+group: production-frontend\n\s+cancel-in-progress: false/.test(t), 'frontend: one publish at a time; a running publish is never cancelled');
  ok(/permissions:\n\s+contents: write/.test(t) && (t.match(/contents: write/g) || []).length === 1, 'frontend: contents: write only, once, on the job (for the gh-pages push)');
  const check = t.indexOf('npm run deploy:check'), live = t.indexOf('npm run deploy:live');
  ok(check > 0 && live > check, 'frontend: the existing checks run first (deploy:check), then the publish (deploy:live)');
  ok(!/npm run deploy\b(?!:)/.test(t) && !/gh-pages -d/.test(t) && !/vite build/.test(t), 'frontend: no parallel build or publish path; it reuses the npm scripts');
  ok(!/VITE_[A-Z_]+:\s*['"]?[01a-z]/.test(t.replace(/VITE_(SUPABASE_URL|SUPABASE_PUBLISHABLE_KEY|CARTO_API_KEY):/g, '')), 'frontend: no feature flags are set here (they live only in scripts/deploy-config.js)');
  for (const n of ['VITE_SUPABASE_URL: ${{ vars.VITE_SUPABASE_URL || secrets.VITE_SUPABASE_URL }}', 'VITE_SUPABASE_PUBLISHABLE_KEY: ${{ secrets.VITE_SUPABASE_PUBLISHABLE_KEY }}', 'VITE_CARTO_API_KEY: ${{ secrets.VITE_CARTO_API_KEY }}']) ok(t.includes(n), `frontend: public setting read as ${n.split(':')[0]}`);
  ok(/github\.ref|GITHUB_REF/.test(t) && /refs\/heads\/main/.test(t), 'frontend: refuses to run from any branch but main');
}

// ---- the Supabase workflow
{
  const t = texts[SUPA];
  ok(/^on:\n\s+workflow_dispatch:/m.test(t) && !/^\s+(push|schedule|pull_request)\s*:/m.test(t.split(/^jobs:/m)[0]), 'supabase: manual trigger only (no push, schedule or pull_request)');
  ok(/type: choice\n\s+options: \[check, apply-migrations, deploy-functions\]/.test(t), 'supabase: the operation is a fixed choice (check, apply-migrations, deploy-functions)');
  ok(/environment:\n\s+name: supabase-production/.test(t), 'supabase: the job uses the supabase-production environment (required reviewers; the only place the credentials exist)');
  ok(/concurrency:\n\s+group: production-supabase\n\s+cancel-in-progress: false/.test(t), 'supabase: one production database operation at a time, never cancelled');
  ok(/permissions:\n\s+contents: read/.test(t) && !/contents: write/.test(t), 'supabase: read-only repository token');
  ok(/CONFIRM|confirm/.test(t) && t.includes('scripts/supabase-deploy.mjs validate'), 'supabase: the request is validated (including the typed confirm phrase) before any credential is used');
  const dry = t.indexOf('db push --remote --skip-vault --dry-run'), cmp = t.indexOf('scripts/supabase-deploy.mjs compare'), apply = t.indexOf('db push --remote --skip-vault --yes');
  ok(dry > 0 && cmp > dry && apply > cmp, 'supabase: dry run, then comparison with the reviewed list, then apply');
  ok((t.match(/db push[^\n]*--yes/g) || []).length === 1 && /db push --remote --skip-vault --yes/.test(t), 'supabase: db push --yes appears once, on the apply step only');
  ok(t.indexOf('up-to-date') > apply, 'supabase: after the apply, the dry run must report nothing pending');
  ok(/if: inputs\.operation == 'apply-migrations'/.test(t) && /if: inputs\.operation == 'deploy-functions'/.test(t), 'supabase: each write runs only for its own operation');
  ok(!/db reset|db remote commit|--force|migration repair|migration up\b/.test(t), 'supabase: no destructive or repair commands');
  ok(/refs\/heads\/main/.test(t), 'supabase: refuses to run from any branch but main');
  ok(!/SUPABASE_SERVICE_ROLE|service_role/i.test(t), 'supabase: the service-role key is not used by the workflow');
}

// ---- the validation workflow: no secrets, read-only, no deploy
{
  const t = texts[CI];
  ok(!/secrets\./.test(t), 'ci-workflows: uses no secrets');
  ok(/permissions:\n\s+contents: read/.test(t), 'ci-workflows: read-only token');
  ok(!/gh-pages|deploy:live|supabase@|db push/.test(t), 'ci-workflows: never deploys or touches Supabase');
}

// ---- Pages behaviour is untouched: the publish still goes to the gh-pages branch with the custom domain file
{
  const pkg = JSON.parse(read('package.json'));
  ok(/gh-pages -d dist/.test(pkg.scripts.deploy) && pkg.scripts['deploy:live'] === 'node scripts/deploy-live.js', 'Pages: npm run deploy still publishes dist to gh-pages with the existing script');
  ok(read('public/CNAME').trim() === 'uavcompanion.com', 'Pages: public/CNAME still names uavcompanion.com');
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
