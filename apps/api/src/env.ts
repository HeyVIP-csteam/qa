/** Minimal shape of the Workers AI binding that this app uses (translation only). */
export interface AiBinding {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  /** Static front end (apps/web/dist). Absent in tests. */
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

export interface AppVariables {
  requestId: string;
}

export type AppEnv = { Bindings: Env; Variables: AppVariables };
