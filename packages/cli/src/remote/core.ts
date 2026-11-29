/**
 * The two calls the CLI makes to core (protocol §10, "Manifests").
 */
import {
  buildPath,
  isProblem,
  ManifestBaseResponseSchema,
  ManifestSubmitRequestSchema,
  ManifestSubmitResponseSchema,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  ROUTES,
  type ManifestBaseResponse,
  type ManifestSubmitRequest,
  type ManifestSubmitResponse,
} from "@consentedge/schema";
import * as v from "valibot";
import { UnavailableError } from "../errors.ts";

/** How long the CLI waits for core before giving up. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** What a call to core needs. */
export interface CoreClientOptions {
  /** Core's base URL, from `consentedge.yaml`. */
  core: string;
  /** The app's slug. */
  app: string;
  /** Bearer token: a GitHub Actions OIDC token (protocol §9, "CI to core"). */
  token?: string;
  /** The `fetch` to use. */
  fetch: typeof fetch;
}

/** Joins core's base URL and a path, keeping a path prefix of the base. */
export function coreUrl(core: string, path: string): string {
  return `${core.replace(/\/+$/, "")}${path}`;
}

async function call(
  options: CoreClientOptions,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const url = coreUrl(options.core, path);
  try {
    return await options.fetch(url, {
      method,
      headers: {
        accept: "application/json, application/problem+json",
        [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
        ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const cause = error instanceof Error ? (error.cause ?? error) : error;
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new UnavailableError(`Cannot reach core at ${url}: ${detail}`);
  }
}

/** Describes a refusal: the problem document (RFC 9457) if there is one, else the status. */
async function refusal(response: Response, what: string): Promise<UnavailableError> {
  let detail = "";
  try {
    const body: unknown = await response.json();
    if (isProblem(body)) detail = `: ${[body.title, body.detail].filter(Boolean).join(". ")}`;
  } catch {
    // Not JSON; the status has to do.
  }
  return new UnavailableError(`Core refused to ${what} (HTTP ${response.status})${detail}`);
}

async function parseBody<const TSchema extends v.GenericSchema>(
  response: Response,
  schema: TSchema,
  what: string,
): Promise<v.InferOutput<TSchema>> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new UnavailableError(`Core's answer to ${what} is not JSON`);
  }
  const parsed = v.safeParse(schema, body);
  if (!parsed.success) {
    const issue = parsed.issues[0];
    throw new UnavailableError(
      `Core's answer to ${what} does not follow protocol ${PROTOCOL_VERSION}: ${v.getDotPath(issue) ?? ""} ${issue.message}`,
    );
  }
  return parsed.output;
}

/**
 * `GET /v1/apps/{app}/manifests/base`: the manifest core compares the next submission with (the
 * one approved to come into force last, otherwise the published one) and the highest revision
 * every purpose ever had, or `null` when core answers 404 (it does not know the app).
 */
export async function fetchBaseManifest(
  options: CoreClientOptions,
): Promise<ManifestBaseResponse | null> {
  const what = "the request for the published manifest";
  const response = await call(options, "GET", buildPath(ROUTES.manifestBase, { app: options.app }));
  if (response.status === 404) return null;
  if (response.status === 401 || response.status === 403) {
    const { message } = await refusal(response, "give the published manifest");
    throw new UnavailableError(
      `${message}\nCore gives the published manifest to the app's CI only: in GitHub Actions the job needs "permissions: id-token: write" and a repository the app trusts; elsewhere pass --token. To check without core, use --base-ref <ref> or --base <file>.`,
    );
  }
  if (!response.ok) throw await refusal(response, "give the published manifest");
  return parseBody(response, ManifestBaseResponseSchema, what);
}

/**
 * `POST /v1/apps/{app}/manifests`: submits a manifest with its sections. The body is checked
 * against the protocol's schema before it is sent. Returns core's answer, which lists the pending
 * policy versions it created.
 */
export async function submitManifest(
  options: CoreClientOptions,
  request: ManifestSubmitRequest,
): Promise<ManifestSubmitResponse> {
  const body = v.parse(ManifestSubmitRequestSchema, request);
  const path = buildPath(ROUTES.manifestSubmit, { app: options.app });
  const response = await call(options, ROUTES.manifestSubmit.method, path, body);
  if (!response.ok) throw await refusal(response, "accept the manifest");
  return parseBody(response, ManifestSubmitResponseSchema, "the submission");
}
