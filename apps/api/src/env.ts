import type { Permission, Role } from '@icx/shared';

/** Minimal shape of the Workers AI binding that this app uses (translation only). */
export interface AiBinding {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  /** Static front end (apps/web/dist) when deployed as a single Worker. Absent on Pages and in tests. */
  ASSETS?: Fetcher;
  /** Absent in tests and in local dev without login; translation then reports "unavailable". */
  AI?: AiBinding;
  APP_ENV: 'production' | 'preview' | 'development' | 'test';
  ALLOWED_ORIGINS: string;
  PASSWORD_PEPPER?: string;
  CUSTOMER_ID_SALT?: string;
  /** Secret that unlocks /setup (database initialisation from the browser). Unset = setup disabled. */
  SETUP_TOKEN?: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  teamId: string | null;
  permissions: Permission[];
  /** Currencies (INR, PKR …) this account may see; null = all. */
  currencies: string[] | null;
}

export interface AppVariables {
  requestId: string;
  user?: AuthUser;
}

export type AppEnv = { Bindings: Env; Variables: AppVariables };
