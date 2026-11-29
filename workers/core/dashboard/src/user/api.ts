/**
 * The user API as the user dashboard calls it. The shapes are core's own, imported as types.
 */
import type { StoredEvent } from "@consentedge/schema";
import type { RequestView } from "../../../src/requests/types.ts";
import type { ChoicesView, ChoiceView, SectionView } from "../../../src/user/types.ts";
import { createClient, type Client } from "../shared/api/client.ts";

export type { ChoicesView, ChoiceView, RequestView, SectionView, StoredEvent };

/** Where the user API is mounted. */
export const USER_API = "/user/api";

/** What core answers when an identity token is exchanged for a session. */
export interface Session {
  token: string;
  expiresAt: string;
  app: string;
  actor: string;
  subject: string;
  org: string | null;
  authority: string[];
}

/** A published policy version as a user sees it. */
export interface VersionSummary {
  id: string;
  document: string;
  locale: string;
  region: string;
  revision: number;
  tier: string;
  effectiveAt: string;
  publishedAt: string | null;
}

/** A published version with its text. */
export interface VersionText extends VersionSummary {
  sections: SectionView[];
}

/** The version in force of a document, with whether the subject accepted it. */
export interface DocumentInForce extends VersionText {
  acceptance: "accepted" | "outdated" | "none";
  acceptedRevision: number | null;
  /** The same for the organisation the session's person acts within; null without one. */
  organisation: {
    subject: string;
    acceptance: "accepted" | "outdated" | "none";
    acceptedRevision: number | null;
  } | null;
}

/** The locale and region the texts are asked for. */
export interface Variant {
  locale?: string | undefined;
  region?: string | undefined;
}

/** The calls of the user dashboard. */
export interface UserApi {
  choices(variant: Variant): Promise<ChoicesView>;
  choose(purpose: string, granted: boolean, policy?: string): Promise<void>;
  /** Records an objection to a purpose that runs without consent. */
  object(purpose: string, policy?: string): Promise<void>;
  documents(variant: Variant): Promise<DocumentInForce[]>;
  versions(document: string, variant: Variant): Promise<VersionSummary[]>;
  version(id: string): Promise<VersionText>;
  /** Accepts a version: for the session's subject, or for `subject` (the organisation). */
  accept(policy: string, subject?: string): Promise<void>;
  noticeShown(policy: string): Promise<void>;
  requests(): Promise<RequestView[]>;
  request(id: string): Promise<RequestView>;
  fileRequest(kind: "export" | "erasure", purpose?: string): Promise<RequestView>;
  records(): Promise<StoredEvent[]>;
}

const id = encodeURIComponent;

/** Exchanges the app's identity token for a session of core. The token is used once. */
export async function openSession(identityToken: string, send?: typeof fetch): Promise<Session> {
  const client = createClient({
    base: USER_API,
    headers: () => ({ authorization: `Bearer ${identityToken}` }),
    ...(send === undefined ? {} : { fetch: send }),
  });
  return client.post<Session>("/session");
}

/** Builds the user API on a client that carries the session token. */
export function userApi(client: Client): UserApi {
  return {
    choices: (variant) => client.get("/choices", { ...variant }),
    choose: async (purpose, granted, policy) => {
      await client.post("/choices", {
        purpose,
        granted,
        ...(policy === undefined ? {} : { policy }),
      });
    },
    documents: async (variant) =>
      (await client.get<{ documents: DocumentInForce[] }>("/documents", { ...variant })).documents,
    versions: async (document, variant) =>
      (
        await client.get<{ versions: VersionSummary[] }>(`/documents/${id(document)}/versions`, {
          ...variant,
        })
      ).versions,
    version: async (version) =>
      (await client.get<{ policyVersion: VersionText }>(`/policy-versions/${id(version)}`))
        .policyVersion,
    object: async (purpose, policy) => {
      await client.post("/objections", { purpose, ...(policy === undefined ? {} : { policy }) });
    },
    accept: async (policy, subject) => {
      await client.post("/acceptances", { policy, ...(subject === undefined ? {} : { subject }) });
    },
    noticeShown: async (policy) => {
      await client.post("/notices", { policy });
    },
    requests: async () => (await client.get<{ requests: RequestView[] }>("/requests")).requests,
    request: async (request) =>
      (await client.get<{ request: RequestView }>(`/requests/${id(request)}`)).request,
    fileRequest: async (kind, purpose) =>
      (
        await client.post<{ request: RequestView }>("/requests", {
          kind,
          ...(purpose === undefined ? {} : { purpose }),
        })
      ).request,
    records: async () => (await client.get<{ events: StoredEvent[] }>("/records")).events,
  };
}

/** The user API on core's own origin for a session token held in memory. */
export function connect(sessionToken: string): UserApi {
  return userApi(
    createClient({ base: USER_API, headers: () => ({ authorization: `Bearer ${sessionToken}` }) }),
  );
}
