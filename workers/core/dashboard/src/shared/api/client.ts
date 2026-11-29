/**
 * The HTTP client both dashboards use for their API: JSON in and out, errors as problem documents.
 * It talks to core's own origin only.
 */
import type { Problem } from "@consentedge/schema";

/** A refused or failed API call. `status` 0 means the request did not reach core. */
export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly status: number;
  /** The problem document core answered with, if it sent one. */
  readonly problem: Problem | null;

  constructor(status: number, problem: Problem | null) {
    super(problem?.title ?? `HTTP ${status}`);
    this.status = status;
    this.problem = problem;
  }

  /** The extension member `code` of the problem, e.g. `not_privacy_contact`. */
  get code(): string | null {
    const code = this.problem?.["code"];
    return typeof code === "string" ? code : null;
  }
}

/** Values of a query string. Empty and missing values are left out. */
export type Query = Readonly<Record<string, string | number | boolean | null | undefined>>;

/** What a client is created with. */
export interface ClientOptions {
  /** The API's base path, e.g. `/admin/api`. */
  base: string;
  /** Headers to add to every request: the session's authorisation, if the dashboard holds one. */
  headers?: () => Record<string, string>;
  /** The `fetch` to use. Tests pass their own. */
  fetch?: typeof fetch;
}

/** A client for one API. */
export interface Client {
  get<T>(path: string, query?: Query): Promise<T>;
  post<T>(path: string, body?: unknown): Promise<T>;
  put<T>(path: string, body: unknown): Promise<T>;
  delete(path: string): Promise<void>;
  /** A response body as a file: its bytes and the name core suggests. */
  download(path: string, query?: Query): Promise<{ blob: Blob; filename: string | null }>;
}

/** The path with its query string. */
export function withQuery(path: string, query: Query = {}): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "" || value === false) continue;
    params.set(name, value === true ? "1" : String(value));
  }
  const text = params.toString();
  return text === "" ? path : `${path}?${text}`;
}

async function problemOf(response: Response): Promise<Problem | null> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "title" in body) return body as Problem;
  } catch {
    // Not a problem document: the status alone is reported.
  }
  return null;
}

/** The file name of a `Content-Disposition: attachment; filename="…"` header. */
export function attachmentName(header: string | null): string | null {
  const match = /filename="([^"\\/]+)"/.exec(header ?? "");
  return match?.[1] ?? null;
}

/** Creates a client for the API at `options.base`. */
export function createClient(options: ClientOptions): Client {
  const send = options.fetch ?? ((input, init) => fetch(input, init));

  async function request(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { accept: "application/json", ...options.headers?.() };
    if (body !== undefined) headers["content-type"] = "application/json";
    let response: Response;
    try {
      response = await send(`${options.base}${path}`, {
        method,
        headers,
        credentials: "same-origin",
        cache: "no-store",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError(0, null);
    }
    if (!response.ok) throw new ApiError(response.status, await problemOf(response));
    return response;
  }

  async function json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await request(method, path, body);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  return {
    get: (path, query) => json("GET", withQuery(path, query)),
    post: (path, body) => json("POST", path, body),
    put: (path, body) => json("PUT", path, body),
    delete: async (path) => {
      await request("DELETE", path);
    },
    download: async (path, query) => {
      const response = await request("GET", withQuery(path, query));
      return {
        blob: await response.blob(),
        filename: attachmentName(response.headers.get("content-disposition")),
      };
    },
  };
}
