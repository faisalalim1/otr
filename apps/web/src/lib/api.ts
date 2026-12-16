import type { ApiErrorBody, ErrorCode } from '@otr/contracts';
import { readSession } from './auth.js';

/** Error thrown by every API call; carries the server's error code and field errors for the UI. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | 'NETWORK_ERROR',
    message: string,
    readonly correlationId?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }

  get fields(): Record<string, string> {
    return (this.details?.fields as Record<string, string>) ?? {};
  }
}

type Options = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Required by the API for any request with side effects; reuse it when retrying the same action. */
  idempotencyKey?: string;
  /** The version you loaded; the server refuses the change if someone else changed it first. */
  ifMatch?: string | number;
};

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

function authHeaders(): Record<string, string> {
  const s = readSession();
  return s ? { Authorization: `Bearer ${s.token}` } : {};
}

async function handle<T>(res: Response): Promise<T> {
  if (res.ok) {
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }
  const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
  // 502/503/504 with no error body come from the proxy in front of the API: the API itself is down or restarting.
  if (!body?.error && [502, 503, 504].includes(res.status)) {
    throw new ApiError(res.status, 'PROVIDER_UNAVAILABLE', "The server isn't responding right now. Please try again in a moment.");
  }
  if (res.status === 401 && readSession()) onUnauthorized();
  throw new ApiError(
    res.status,
    body?.error.code ?? 'INTERNAL_ERROR',
    body?.error.message ?? `Request failed (${res.status})`,
    body?.error.correlationId,
    body?.error.details,
  );
}

export async function api<T>(path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...authHeaders() };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
  if (opts.ifMatch !== undefined) headers['If-Match'] = `"${String(opts.ifMatch).replace(/"/g, '')}"`;
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', "Can't reach the server. Check your connection and try again.");
  }
  return handle<T>(res);
}

export async function uploadPhoto(file: File): Promise<{ fileId: string }> {
  const form = new FormData();
  form.append('file', file);
  let res: Response;
  try {
    res = await fetch('/api/v1/me/uploads', { method: 'POST', headers: authHeaders(), body: form });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', "Can't reach the server. Check your connection and try again.");
  }
  return handle(res);
}

/** Fetches a protected file (evidence photo) and returns a local object URL. */
export async function fetchFileUrl(path: string): Promise<string> {
  const res = await fetch(path, { headers: authHeaders() });
  if (!res.ok) throw new ApiError(res.status, 'NOT_FOUND', 'Photo not available.');
  return URL.createObjectURL(await res.blob());
}

export function newKey() {
  return crypto.randomUUID();
}

/** Downloads a protected file (a CSV export) with the session token and saves it. */
export async function downloadFile(path: string, fallbackName: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, { headers: authHeaders() });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', "Can't reach the server. Check your connection and try again.");
  }
  if (!res.ok) return handle<void>(res);
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
