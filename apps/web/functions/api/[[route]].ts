import { app } from '@icx/api/app';
import { handle } from 'hono/cloudflare-pages';

/**
 * Cloudflare Pages Function: every /api/* request is handled by the same Hono app as the Worker build.
 * Pages only runs Functions for /api/*; all other paths are free static-asset requests.
 */
export const onRequest = handle(app);
