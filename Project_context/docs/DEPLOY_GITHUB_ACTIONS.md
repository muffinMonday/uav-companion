# Deploying from GitHub Actions

Production can be deployed entirely from GitHub's Actions tab. No local machine is needed and no credential is kept on one.
This page lists what to configure once in the repository, what each workflow does, and how to run it. The rules behind the
frontend publish (the feature flags, the checks) are in `scripts/deploy-config.js` and [DEVELOPMENT.md](DEVELOPMENT.md); the workflows reuse them and add no flags.

## Workflows

| File | Runs when | What it does | Writes to |
|---|---|---|---|
| `.github/workflows/deploy-frontend.yml` | manual, or on every push to `main` **only if** `FRONTEND_AUTO_DEPLOY` is `true` (currently not set: automatic deployment is off) | `npm run deploy:check`, then `npm run deploy:live` (the existing pipeline: build, bundle checks, data preflight, publish to the `gh-pages` branch) | the `gh-pages` branch (site: https://uavcompanion.com/) |
| `.github/workflows/deploy-supabase.yml` | manual only | `check` (read-only dry run), `apply-migrations` (exact reviewed list), `deploy-functions` (named Edge Functions) | the production Supabase project |
| `.github/workflows/ci-workflows.yml` | pull requests and pushes that change the workflows or the checker | actionlint, and the workflow and checker tests | nothing (read-only, no secrets) |

Pull requests never run the two deploy workflows, and they have no `pull_request` trigger. Forks receive no secrets in any case.

## Repository settings to configure (once)

Settings are in GitHub: **Settings** of the repository (`muffinMonday/uav-companion`).

### 1. Environment `production` (frontend)

The frontend job reads the public settings from the repository's own variables and secrets: `VITE_SUPABASE_URL` (a variable, or a secret of the same name), `VITE_SUPABASE_PUBLISHABLE_KEY` and `VITE_CARTO_API_KEY` (secrets). The environment is needed only for approval and the `main` branch rule; it does not have to hold these values. An environment value with the same name would override the repository one.

**Settings > Environments > New environment > `production`**

- **Required reviewers:** add yourself (at least one person other than the one who triggers the run, if you want a second approval; GitHub allows self-approval unless "Prevent self-review" is on).
- **Deployment branches:** *Selected branches* > `main` only.
- **Environment secrets** (values are write-only once saved):
  - `VITE_SUPABASE_PUBLISHABLE_KEY`: the Supabase **publishable** (anon) key. Never the service-role key.
  - `VITE_CARTO_API_KEY`: the CARTO key the dark basemap uses.
- **Environment variables:**
  - `VITE_SUPABASE_URL`: `https://tgptrtcuaryyyfzhrffm.supabase.co`

These three values are public by design (they end up in the public bundle). They are kept as secrets/variables so they are not hard-coded in the repository and so the environment's reviewers gate their use.

### 2. Repository variable `FRONTEND_AUTO_DEPLOY`

**Settings > Secrets and variables > Actions > Variables > New repository variable**

- Leave it **unset** for now. Automatic deployment on push is disabled while it is unset or any value other than `true`.
- To enable it later, set it to exactly `true`. Every push to `main` then waits for approval in the `production` environment before it publishes.

### 3. Environment `supabase-production` (database and functions)

**Settings > Environments > New environment > `supabase-production`**

- **Required reviewers:** yourself (and a second person if you have one). The run stops at this approval before any credential is released.
- **Deployment branches:** *Selected branches* > `main` only.
- **Environment secrets:**
  - `SUPABASE_ACCESS_TOKEN`: a Supabase personal access token (Supabase dashboard > Account > Access Tokens). It is account-wide, so create it for this purpose, name it `github-actions-deploy`, and revoke it when no longer needed.
  - `SUPABASE_DB_PASSWORD`: the production database password (Supabase dashboard > Project Settings > Database). Reset it in the same place if it was ever shared.
- **Environment variables:**
  - `SUPABASE_PROJECT_REF`: `tgptrtcuaryyyfzhrffm` (the project reference; not a secret). A repository or environment secret of the same name is also supported; the variable takes precedence when set.

### 4. Repository Actions settings

**Settings > Actions > General**

- **Fork pull request workflows:** *Require approval for all outside collaborators* (recommended).
- **Workflow permissions:** *Read repository contents permission* (the default). The workflows also declare `permissions:` themselves; these are the minimum.
- **Allow actions:** either all actions, or *Allow select actions* with `actions/checkout`, `actions/setup-node` and `rhysd/actionlint`.

### 5. Branch protection for `main` (recommended)

**Settings > Branches > Add rule for `main`**

- Require a pull request before merging, and require the status check **Validate deployment workflows / actionlint** and **Validate deployment workflows / Workflow and checker tests** to pass.

### 6. GitHub Pages (must stay as it is)

**Settings > Pages**: *Deploy from a branch*, branch `gh-pages`, folder `/ (root)`, custom domain `uavcompanion.com`. The workflows publish to this branch exactly as `npm run deploy` always has. Do not change the source to "GitHub Actions": that would switch the site to a different publishing path.

### Not configured by these workflows

- **Edge Function secrets** (`HEIGIT_API_KEY`, `AREA_PHOTO_CLEANUP_SECRET`, `STEAM_*`, the marker-photo cleanup secret, and so on) are set in Supabase, not by the workflows. Changing them remains a manual step.
- **The existing scheduled workflows** (`steam-daily.yml`, `area-photo-cleanup.yml`) keep their own repository secrets (`STEAM_CRON_SECRET`, `AREA_PHOTO_CLEANUP_SECRET`). Nothing here changes them.

## Running a workflow

### Frontend

1. Open the **Actions** tab > **Deploy frontend (GitHub Pages)**.
2. **Run workflow**, branch **main**, **Run workflow**.
3. The run reaches the `production` environment and shows **Review deployments**. Open it, check the commit, tick `production`, approve.
4. Watch the run. A successful run ends with a summary naming the commit. Pages takes one to five minutes to serve it.

If the run fails before the publish step, nothing was published. Read the failing step: missing settings name the variable or secret that is not set; `deploy:check` names the rule that failed.

### Supabase: check first (read-only)

1. **Actions** > **Deploy Supabase (manual, reviewed)** > **Run workflow**, branch **main**.
2. `operation`: **check**. Leave the other fields empty. Run.
3. Approve in `supabase-production` (the approval is needed before the run can start the job, because the job uses that environment).
4. In the run, the step **Dry run** prints the pending migrations. The summary lists them. Compare them with the migration files you reviewed.

### Supabase: apply reviewed migrations

Only after a `check` run that shows the migrations you expect:

1. **Run workflow**, branch **main**.
2. `operation`: **apply-migrations**.
3. `expected_migrations`: the 14-digit versions you reviewed, comma-separated, for example `20261202100000,20261202110000`.
4. `confirm`: `APPLY-REVIEWED-PRODUCTION-CHANGES` (exactly).
5. Run, then approve in `supabase-production`.

The workflow then:

- dry-runs again and **fails if the pending list is not exactly `expected_migrations`** (an extra pending migration, or a reviewed one that is not pending). Nothing is applied in that case.
- applies with `db push --remote --skip-vault --yes`;
- dry-runs again and **fails unless Supabase reports nothing pending**.

### Supabase: deploy Edge Functions

1. **Run workflow**, branch **main**.
2. `operation`: **deploy-functions**.
3. `functions`: folder names, comma-separated, for example `marker-photo,marker-photo-upload`. Up to ten; `_shared` is never a function.
4. `confirm`: `APPLY-REVIEWED-PRODUCTION-CHANGES`.
5. Run, then approve in `supabase-production`.

Each function deploys with the `verify_jwt` setting in `supabase/config.toml`. Function secrets are not changed.

## What the workflows guarantee, and what they do not

Guaranteed by the workflow files (checked by `tests/deploy-workflows-unit.mjs` and `tests/supabase-deploy-unit.mjs`):

- No pull-request or `pull_request_target` trigger in the deploy workflows.
- Every action is pinned to a full commit SHA. Top-level permissions are empty; each job declares only what it needs (`contents: write` for the frontend publish, `contents: read` for Supabase).
- Production secrets are passed only as environment values of the steps that use them; no step prints them. The Supabase secrets are released only after the `supabase-production` approval.
- Each production run is refused from any branch other than `main`; the environment's branch rule is a second guard.
- One production run at a time per workflow; running jobs are never cancelled.
- Database changes: a dry run first, an exact comparison with the reviewed list, an explicit confirm phrase, and a check after the apply.
- The frontend reuses `npm run deploy:check` and `npm run deploy:live`; it adds no feature flags.

Not guaranteed, or not verified here:

- The workflows have **not been run on GitHub yet**. They were checked by the tests above and by a local run of `npm run deploy:check` and the region-data restore in a clean clone. `actionlint` runs in `ci-workflows.yml` on GitHub; it was not run locally.
- The Supabase dry-run output is parsed from the CLI text (`pending` lists `<14 digits>_<name>.sql`; `up to date` means nothing pending). The first `check` run confirms the parsing against the live output; if the output differs, the workflow fails rather than applying.
- Between the comparison and the apply, a migration added by someone else on the production project would also be applied. The post-apply check reports it, but after it is applied. Run `apply-migrations` only when nobody else is changing the database.
- The function deploy uses the Supabase CLI's default bundling, which needs Docker (present on the `ubuntu-latest` runner).
- The access token is account-wide. Rotate it and the database password if the environment's secrets are ever exposed.

## Checking a deployment

- Frontend: `https://uavcompanion.com/` serves the `main-*.js` of the build. `git fetch origin gh-pages` and compare the commit in the run summary.
- Supabase: the summary of the run lists the operation and result; the `check` run lists what is pending.

## Rollback

- Frontend: revert the offending commit on `main` (a reviewed change, through a pull request), then run **Deploy frontend** again. The workflows run from `main` only, so an older build is never redeployed from another branch. The previous `gh-pages` commit is the emergency fallback (`git log origin/gh-pages`), handled by the owner outside these workflows.
- Database: migrations are not rolled back by the workflow. Write a new, reviewed forward migration (see [DATABASE.md](DATABASE.md)).
