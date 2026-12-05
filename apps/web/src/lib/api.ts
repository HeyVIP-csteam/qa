export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(`${status} ${code}`);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    let code = 'REQUEST_FAILED';
    try {
      code = ((await res.json()) as { error?: string }).error ?? code;
    } catch {
      // non-JSON error body
    }
    throw new ApiError(res.status, code);
  }
  return (await res.json()) as T;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  version: string;
  env: string;
  plan: string;
  db: 'ok' | 'error';
  translation: 'configured' | 'not_configured';
  time: string;
}

export interface UsageAlert {
  metric: string;
  label: string;
  state: 'warn' | 'paused';
  percent: number;
  resetsAt: string;
}
