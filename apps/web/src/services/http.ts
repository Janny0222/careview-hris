import axios, { AxiosError, type AxiosRequestConfig, type InternalAxiosRequestConfig } from 'axios';

/** The one HTTP client for the API. Cookies carry the session; JS never sees the tokens. */
export const http = axios.create({ baseURL: '/api/v1', withCredentials: true });

const MUTATING = new Set(['post', 'put', 'patch', 'delete']);

/**
 * Defense in depth on top of the UNAUTHENTICATED code check below: a 401 from these means "wrong credentials / code / token", not "access token expired", so it
 * is passed straight to the caller. Refreshing on them would loop or mask the real error.
 */
const NO_REFRESH = new Set([
  '/auth/login',
  '/auth/refresh',
  '/auth/logout',
  '/auth/activate',
  '/auth/mfa/verify-login',
]);

interface RetryableConfig extends InternalAxiosRequestConfig {
  _retried?: boolean;
}

export function readCookie(name: string): string | undefined {
  for (const part of document.cookie.split(';')) {
    const [rawKey, ...rest] = part.trim().split('=');
    if (rawKey === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

http.interceptors.request.use((config) => {
  if (MUTATING.has((config.method ?? 'get').toLowerCase())) {
    const csrf = readCookie('cv_csrf');
    if (csrf) config.headers.set('X-CSRF-Token', csrf);
  }
  return config;
});

let unauthorizedHandler: (() => void) | null = null;

/**
 * Called once a request is still unauthenticated after a refresh attempt. The app uses it to
 * drop the cached user, which sends RequireAuth to /login with the return URL.
 */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

let refreshInFlight: Promise<void> | null = null;

/** One refresh at a time: concurrent 401s all wait on the same promise. */
function refreshSession(): Promise<void> {
  refreshInFlight ??= http
    .post('/auth/refresh')
    .then(() => undefined)
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

function pathOf(config: AxiosRequestConfig): string {
  const url = config.url ?? '';
  const path = url.startsWith('/api/v1') ? url.slice('/api/v1'.length) : url;
  return (path.split('?')[0] ?? '').replace(/\/+$/, '').toLowerCase();
}

/** The error code of a response body; a blob download carries the JSON envelope as a Blob. */
async function errorCodeOf(data: unknown): Promise<unknown> {
  if (data instanceof Blob) {
    try {
      return (JSON.parse(await data.text()) as { error?: { code?: unknown } }).error?.code;
    } catch {
      return undefined;
    }
  }
  return (data as { error?: { code?: unknown } } | undefined)?.error?.code;
}

http.interceptors.response.use(undefined, async (error: unknown) => {
  if (!(error instanceof AxiosError) || error.response?.status !== 401 || !error.config) {
    throw error;
  }
  const config = error.config as RetryableConfig;
  // Only a missing/expired session is worth a refresh. Other 401 codes (MFA_INVALID on
  // enroll/confirm, INVALID_CREDENTIALS, ...) mean "wrong input": refreshing would rotate the
  // token for nothing and replaying would fail again and sign the user out.
  const code = await errorCodeOf(error.response.data);
  if (code !== 'UNAUTHENTICATED' || NO_REFRESH.has(pathOf(config))) throw error;
  if (config._retried) {
    unauthorizedHandler?.();
    throw error;
  }
  try {
    await refreshSession();
  } catch {
    unauthorizedHandler?.();
    throw error;
  }
  config._retried = true;
  return http.request(config);
});

/** The API error envelope, `{ error: { code, message, details?, correlationId } }`. */
export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
  correlationId?: string;
}

export interface ApiError {
  status: number | null;
  code: string | null;
  message: string;
  details?: unknown;
}

/** Normalises anything thrown by `http` into status + code + message. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof AxiosError) {
    const body = error.response?.data as { error?: Partial<ApiErrorBody> } | undefined;
    return {
      status: error.response?.status ?? null,
      code: body?.error?.code ?? null,
      message:
        body?.error?.message ??
        (error.response ? 'Something went wrong. Please try again.' : 'Cannot reach the server.'),
      details: body?.error?.details,
    };
  }
  return { status: null, code: null, message: 'Something went wrong. Please try again.' };
}

/** The list envelope, `{ data, meta: { page, pageSize, total } }`. */
export interface ListResponse<T> {
  data: T[];
  meta: { page: number; pageSize: number; total: number };
}
