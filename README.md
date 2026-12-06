# ICX QA Intelligence System

Customer-service QA monitoring platform that runs entirely on **Cloudflare's free plan**:
one Cloudflare Pages project (React front end + `/api/*` Pages Functions) · D1 (database) · R2 (documents) · Workers AI (translation only) ·
a TypeScript rule-based QA engine. No Anthropic, Google Translation, Supabase or Firebase.

## Status

| Milestone | Status |
| --- | --- |
| 1. Project architecture | Done: monorepo, API Worker, React shell, UsageGuard, CI, billing-safety gate |
| 2. Database schema | Done: 24 D1 tables, immutability triggers, defaults, seed generator |
| 3. Authentication & roles | Done: sign-in, activation/reset links, RBAC, users, permissions, activity logs, agents & teams |
| 4. Dashboard | Done: KPIs, trends, categories, agent performance, free-tier usage page, settings |
| 5. ICX chat reader | Done: signs in to ICX Genie with its own account and reads finished chats every minute (Administration > ICX Connection) |
| 6. Chat monitoring & human review | Done: three-panel view (chat list / chat room / QA panel), Review Queue, confirm / reject / change severity / comment / override with append-only history |
| 7. SOP management | Done: upload PDF / Word / Excel / TXT (text read in the browser), rule-like sentences highlighted, 8 rule types, test on recent chats, approval (own permission), versions with rule carry-over, general checks (Not Defined in SOP) |
| 8. Rule-based QA engine | Done: checks every chat against the approved rules every minute (trigger Worker → /api/qa/run), pass / fail / review + score from Settings thresholds, findings, sampling for review, re-check, Dashboard figures |
| 9. Translation | Done: translate a chat on demand with Workers AI (m2m100; romanised Hindi / Urdu via Llama 3.1 8B fp8; free allowance only, per-user and daily safety limits, pauses with a warning, no paid fallback); translations stored so each chat is paid once |
| 10. QA reports | Done: 9 reports (daily, weekly, monthly, agent, team, category, SOP compliance, critical findings, repeat mistakes), drill-down to the exact message, Excel export and print-to-PDF made in the browser, exports logged |

## Repository layout

```
apps/web/            React + Vite + Tailwind app; functions/api/ = Pages Functions; wrangler.jsonc = Pages config
apps/api/            Hono /api/* app (shared by Pages and the optional Worker build), tests
  src/usage/         UsageGuard + the ONLY modules allowed to call Workers AI or write to R2
  src/icx/           ICX Genie reader (read-only): client, field extraction, sync, connection test
apps/cron/           Tiny trigger Worker: calls /api/icx/run every minute (Pages has no scheduler)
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

The site is ONE Pages project named `csteam-qa`, plus a tiny trigger Worker for the ICX reader:

* `https://csteam-qa.pages.dev/` serves the React app (static assets: free, unlimited)
* `/api/*` runs Pages Functions (counts toward the free 100,000 requests/day)
* Pages has no cron; the small clean-up jobs run after ~1 in 50 API requests instead
* The ICX reader is driven by `apps/cron/worker.js` (a free Worker with an every-minute Cron Trigger)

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
4. Pages project > Settings > **Variables and Secrets** > add three variables of type **Secret**,
   each a long random string (at least 16 characters):
   `PASSWORD_PEPPER`, `CUSTOMER_ID_SALT`, `SETUP_TOKEN`. Keep `SETUP_TOKEN` somewhere safe.
   Then Deployments > Retry the latest deployment so it picks them up.
5. Open `https://<project>.pages.dev/setup`, enter the `SETUP_TOKEN` and click
   **Initialize / update database**. Do the same whenever a release adds a database update.
   (Alternative with Node installed: `cd apps/web && npx wrangler d1 migrations apply DB --remote`.
   Both methods share the same `d1_migrations` record, so they can be mixed.)

D1, R2 and Workers AI bindings come from `apps/web/wrangler.jsonc`; you do not add them by hand.
After this, every push to `main` rebuilds and redeploys the site automatically.

### Reading chats from ICX

1. Ask the ICX admin for a **separate Genie account** for the QA system, able to view the INR and PKR
   workspaces. Never use the busy-message / auto-close account: a second sign-in cancels the first.
2. Administration > **ICX Connection** > Genie account: enter it > **Test connection**. The result shows
   the status values ICX uses, a sample chat, and how every message's sender was recognised.
3. **Create trigger key**, then follow *Set-up steps*: create the Worker `csteam-qa-trigger`, paste
   `apps/cron/worker.js`, add the secret `TRIGGER_KEY` and the Cron Trigger `* * * * *`.
   Each minute the Worker calls `/api/icx/run` (read chats) and then `/api/qa/run` (check chats).
4. Reading settings > tick **Read ICX chats automatically** > Save.

Each run reads one page of the chat list and a few chats (<= 30 ICX requests, a few D1 rows each).
Only chats with the configured status (default `CLOSED`) are read. Chats are stored once; the
customer ID is stored only as a salted hash. Nothing is ever sent to ICX customers.

Do **not** seed the remote database with large demo data: imports count against D1's free
100,000 rows written per day.

### Alternative: a single Worker

`apps/api/wrangler.jsonc` deploys the same app as one Worker (static assets + API + a real daily cron) at
`icx-qa.<account>.workers.dev`: Create application > From Git repository > Continue with GitHub, root
directory `apps/api`, build command `cd ../.. && npx -y pnpm@10.28.0 install --frozen-lockfile && npx -y pnpm@10.28.0 --filter @icx/web build`,
deploy command `npx wrangler deploy`.
