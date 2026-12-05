import { app } from './app';
import type { Env } from './env';
import { runHousekeeping } from './housekeeping';

/** Worker deployment entry (alternative to Cloudflare Pages). Pages uses apps/web/functions/api/[[route]].ts. */
export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runHousekeeping(env.DB));
  },
} satisfies ExportedHandler<Env>;
