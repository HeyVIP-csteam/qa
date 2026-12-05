# ICX QA Intelligence System

Customer-service QA monitoring platform that runs entirely on **Cloudflare's free plan**:
one Cloudflare Pages project (React front end + `/api/*` Pages Functions) · D1 (database) · R2 (documents) · Workers AI (translation only) ·
a TypeScript rule-based QA engine. No Anthropic, Google Translation, Supabase or Firebase.

## Status

| Milestone | Status |
| --- | --- |
| 1. Project architecture | Done: monorepo, API Worker, React shell, UsageGuard, CI, billing-safety gate |
| 2. Database schema | Done: 24 D1 tables, immutability triggers, defaults, seed generator |
| 3. Authentication & roles | Next |
| 4–10 | Planned (see the architecture plan) |

## Repository layout

```
apps/web/            React + Vite + Tailwind app; functions/api/ = Pages Functions; wrangler.jsonc = Pages config
apps/api/            Hono /api/* app (shared by Pages and the optional Worker build), tests
  src/usage/         UsageGuard + the ONLY modules allowed to call Workers AI or write to R2
packages/shared/     Types, enums, RBAC matrix, free-tier limits, canonical hashing
packages/db/         D1 migrations (SQL) and the demo seed generator
scripts/             check-billing-safety.mjs (CI gate)
```

## Billing protection (summary)

* The account stays on **Workers Free**. On that plan Workers, D1 and Workers AI return errors
  instead of charging when an allowance runs out.
* **R2 is billed beyond its free tier**, so the app refuses uploads at 8 GB stored or 800,000 write
  operations per month (`apps/api/src/usage/r2.ts`).
* Translation reserves its estimated Neurons before every call and pauses at 8,000/day (default,
  configurable up to but never above 10,000). Per-user cap 1,500/day. There is no fallback provider.
* `pnpm check:billing` fails CI on forbidden SDKs/domains, paid-only Wrangler settings, or any
  Workers AI / R2 write outside `apps/api/src/usage/`.
* Tests use `wrangler.test.jsonc`, which has **no AI binding**, so tests can never spend Neurons.

## Local development

Requires Node 22 and pnpm 10.

```bash
pnpm install
pnpm db:migrate:local          # create local D1 tables
pnpm db:seed:local             # 2,000 demo chat sessions (local only)
pnpm dev:api                   # http://127.0.0.1:8787/api/health
pnpm dev:web                   # http://localhost:5173 (proxies /api to the Worker)
pnpm ci                        # billing check + typecheck + tests + build
```

Note: `wrangler dev` with the production config proxies the `AI` binding to your real account.
Use `wrangler dev --config wrangler.test.jsonc` if you want local development with no AI binding.

## Deployment (Cloudflare Pages)

Everything is ONE Pages project named `icx-qa`:

* `https://icx-qa.pages.dev/` serves the React app (static assets: free, unlimited)
* `/api/*` runs Pages Functions (counts toward the free 100,000 requests/day)
* Pages has no cron; the small clean-up jobs run after ~1 in 50 API requests instead

A custom domain can be added or changed later: Pages project > **Custom domains**.

### One-time setup in the Cloudflare dashboard

1. **D1** > Create > name `icx-qa`. Copy its *Database ID* into `apps/web/wrangler.jsonc`
   (and `apps/api/wrangler.jsonc`), field `database_id`, and push.
2. **R2** > Create bucket > name `icx-qa-files` (Cloudflare asks for a payment method the first time;
   the app caps usage below the free tier).
3. **Workers & Pages** > Create application > **Pages** > Connect to Git > pick this repository:
   * Project name: `icx-qa` (becomes `icx-qa.pages.dev`; cannot be renamed later)
   * Production branch: `main`
   * Framework preset: `None`
   * Root directory: `apps/web`
   * Build command: `npx -y pnpm@10.28.0 install --frozen-lockfile && npx -y pnpm@10.28.0 build`
   * Build output directory: `dist`
   * Environment variables: `NODE_VERSION` = `22`, `SKIP_DEPENDENCY_INSTALL` = `1`
4. Pages project > Settings > **Variables and Secrets** > add two secrets (type: Secret):
   `PASSWORD_PEPPER` and `CUSTOMER_ID_SALT`, each a long random string, e.g. from
   `node -e "console.log(crypto.randomBytes(32).toString('base64url'))"`.
   Then Deployments > Retry the latest deployment so it picks them up.
5. Create the database tables once (and again whenever a new migration is added), from a computer with Node 22:
   ```bash
   npx wrangler login
   cd apps/web && npx wrangler d1 migrations apply DB --remote
   ```
   Or let GitHub Actions do it: add repository secrets `CLOUDFLARE_API_TOKEN` (D1 edit) and
   `CLOUDFLARE_ACCOUNT_ID`, and the repository variable `CF_DEPLOY=true`.

D1, R2 and Workers AI bindings come from `apps/web/wrangler.jsonc`; you do not add them by hand.
After this, every push to `main` rebuilds and redeploys the site automatically.

Do **not** seed the remote database with large demo data: imports count against D1's free
100,000 rows written per day.

### Alternative: a single Worker

`apps/api/wrangler.jsonc` deploys the same app as one Worker (static assets + API + a real daily cron) at
`icx-qa.<account>.workers.dev`: Create application > From Git repository > Continue with GitHub, root
directory `apps/api`, build command `cd ../.. && npx -y pnpm@10.28.0 install --frozen-lockfile && npx -y pnpm@10.28.0 --filter @icx/web build`,
deploy command `npx wrangler deploy`.
