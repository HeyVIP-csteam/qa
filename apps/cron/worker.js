/**
 * ICX QA trigger Worker. Cloudflare Pages has no scheduler, so this tiny Worker calls the QA
 * system once a minute:
 *   1. /api/icx/run  reads a small batch of finished ICX chats
 *   2. /api/qa/run   checks a small batch of chats against the approved SOP rules
 * Two separate requests, so each one gets its own CPU budget on the free plan.
 *
 * Settings (Worker > Settings > Variables and Secrets):
 *   TRIGGER_KEY  (Secret)          the key from Administration > ICX Connection > Trigger key
 *   TARGET_URL   (Text, optional)  the site, default https://csteam-qa.pages.dev
 *                                  (an old value ending in /api/icx/run also works)
 * Trigger (Worker > Settings > Triggers > Cron Triggers): * * * * *   (every minute)
 *
 * Free plan: 1,440 runs a day (2,880 site requests), far below the 100,000 daily requests.
 */
export default {
  async scheduled(_event, env) {
    if (!env.TRIGGER_KEY) {
      console.log('TRIGGER_KEY is not set');
      return;
    }
    const site = (env.TARGET_URL || 'https://csteam-qa.pages.dev').replace(/\/api\/icx\/run\/?$/, '').replace(/\/$/, '');
    for (const path of ['/api/icx/run', '/api/qa/run']) {
      try {
        const res = await fetch(site + path, { method: 'POST', headers: { authorization: `Bearer ${env.TRIGGER_KEY}` } });
        console.log(path, res.status, (await res.text()).slice(0, 300));
      } catch (e) {
        console.log(path, 'failed', String(e));
      }
    }
  },
  async fetch() {
    return new Response('ICX QA trigger Worker. It runs on its own every minute; nothing to see here.', { headers: { 'content-type': 'text/plain' } });
  },
};
