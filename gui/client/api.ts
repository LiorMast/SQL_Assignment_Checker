/** Calls to the server's JSON API. Every call carries `X-Grader: 1`, which the server requires for changes. */

export class ApiError extends Error {
  readonly status: number;
  /** The answer's JSON body (e.g. a 409's `{ conflicts }`), when it had one. */
  readonly data: unknown;
  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

/**
 * `api<T>('GET', '/api/overview')`, `api('PUT', path, body)`. A body is sent as JSON, except a Blob
 * (an uploaded file), which is sent as is. A non-2xx answer throws `ApiError` with the server's
 * `{ error }` message and the body as `data`; status 0 means the server could not be reached.
 */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'X-Grader': '1', Accept: 'application/json' };
  let payload: BodyInit | undefined;
  if (body instanceof Blob) {
    payload = body;
    headers['Content-Type'] = body.type || 'application/octet-stream';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: payload });
  } catch {
    throw new ApiError(0, 'אין חיבור לשרת');
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const error = data && typeof data === 'object' && 'error' in data ? (data as { error: unknown }).error : undefined;
    throw new ApiError(res.status, typeof error === 'string' ? error : `שגיאה ${res.status} ${res.statusText}`.trim(), data);
  }
  return data as T;
}
