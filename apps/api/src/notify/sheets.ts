/**
 * Google Sheets with a service account (a robot Google account, free, no billing): the Sheet is shared with its
 * e-mail as editor, and the JSON key is uploaded in Notifications (stored encrypted). Sign-in is a JWT signed
 * with the key (RS256, Web Crypto), exchanged for a one-hour access token.
 */
import type { FetchFn } from './telegram';

export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export class SheetsError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://sheets.googleapis.com/v4/spreadsheets';

/** Parses an uploaded key file; throws when it is not a service-account key. */
export function parseServiceAccountKey(text: string): ServiceAccountKey {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error('not a JSON file');
  }
  if (j.type !== 'service_account' || typeof j.client_email !== 'string' || typeof j.private_key !== 'string' || !j.private_key.includes('PRIVATE KEY')) {
    throw new Error('not a service-account key (it needs "type": "service_account", "client_email" and "private_key")');
  }
  return { client_email: j.client_email, private_key: j.private_key, token_uri: typeof j.token_uri === 'string' ? j.token_uri : undefined };
}

const b64url = (bytes: Uint8Array | string) => {
  const s = typeof bytes === 'string' ? btoa(unescape(encodeURIComponent(bytes))) : btoa(String.fromCharCode(...bytes));
  return s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function signJwt(key: ServiceAccountKey, now: number): Promise<string> {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const iat = Math.floor(now / 1000);
  const claims = b64url(JSON.stringify({ iss: key.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }));
  const pem = key.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const k = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', k, new TextEncoder().encode(`${header}.${claims}`)));
  return `${header}.${claims}.${b64url(sig)}`;
}

// One token per key, kept while this Worker instance lives.
const tokens = new Map<string, { token: string; until: number }>();

export class Sheets {
  constructor(
    private key: ServiceAccountKey,
    private fetchFn: FetchFn = (u, i) => fetch(u, i),
  ) {}

  private async token(): Promise<string> {
    const cached = tokens.get(this.key.client_email);
    if (cached && cached.until > Date.now() + 60_000) return cached.token;
    const res = await this.fetchFn(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: await signJwt(this.key, Date.now()) }).toString(),
    });
    const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
    if (!res.ok || !j.access_token) throw new SheetsError(`Google sign-in failed: ${j.error_description ?? j.error ?? `HTTP ${res.status}`}`, res.status);
    tokens.set(this.key.client_email, { token: j.access_token, until: Date.now() + (j.expires_in ?? 3600) * 1000 });
    return j.access_token;
  }

  private async req<T>(method: string, url: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method,
        headers: { authorization: `Bearer ${await this.token()}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      if (e instanceof SheetsError) throw e;
      throw new SheetsError(`cannot reach Google: ${(e as Error).message}`, 0);
    }
    const j = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!res.ok) {
      const msg = j.error?.message ?? `HTTP ${res.status}`;
      throw new SheetsError(
        res.status === 403 || res.status === 404 ? `${msg} (is the Sheet shared with ${this.key.client_email} as Editor?)` : msg,
        res.status,
      );
    }
    return j;
  }

  /** Title and tabs (name → sheetId). */
  async info(spreadsheetId: string) {
    const j = await this.req<{ properties: { title: string }; sheets: { properties: { sheetId: number; title: string } }[] }>(
      'GET',
      `${API}/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties(sheetId,title)`,
    );
    return { title: j.properties.title, tabs: new Map(j.sheets.map((s) => [s.properties.title, s.properties.sheetId])) };
  }

  async values(spreadsheetId: string, range: string): Promise<string[][]> {
    const j = await this.req<{ values?: string[][] }>(
      'GET',
      `${API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`,
    );
    return j.values ?? [];
  }

  async update(spreadsheetId: string, range: string, row: (string | number)[]) {
    await this.req('PUT', `${API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`, { range, majorDimension: 'ROWS', values: [row] });
  }

  async batch(spreadsheetId: string, requests: unknown[]) {
    await this.req('POST', `${API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, { requests });
  }

  /** Notes of column A (rows 1..n), to find the row a finding was written to. */
  async notesOfColumnA(spreadsheetId: string, tab: string, rows: number): Promise<(string | null)[]> {
    const j = await this.req<{ sheets?: { data?: { rowData?: { values?: { note?: string }[] }[] }[] }[] }>(
      'GET',
      `${API}/${encodeURIComponent(spreadsheetId)}?ranges=${encodeURIComponent(`'${tab}'!A1:A${rows}`)}&fields=sheets.data.rowData.values.note`,
    );
    const data = j.sheets?.[0]?.data?.[0]?.rowData ?? [];
    return data.map((r) => r.values?.[0]?.note ?? null);
  }
}

/** Spreadsheet ID from a Sheet link (or the ID itself). */
export function sheetIdFrom(input: string): string | null {
  const s = input.trim();
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1]!;
  return /^[a-zA-Z0-9_-]{20,}$/.test(s) ? s : null;
}
