import type { Context } from 'hono';
import type { ZodType } from 'zod';

export class HttpError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409 | 411 | 413 | 415 | 422 | 423 | 429 | 503,
    public readonly code: string,
    public readonly detail?: unknown,
  ) {
    super(code);
  }
}

/** Parse and validate a JSON body; throws 422 with field errors when invalid. */
export async function body<T>(c: Context, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpError(400, 'INVALID_JSON');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(
      422,
      'VALIDATION_FAILED',
      parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return parsed.data;
}

export const nowIso = () => new Date().toISOString();
