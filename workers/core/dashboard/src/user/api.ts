/**
 * The user API as the privacy portal calls it. The shapes are core's own, imported as types.
 */
import type { ConsentProof, ConsentState, StoredEvent } from "@consentedge/schema";
import type {
  ChoiceDeclaration,
  ChoicesView,
  PortalRequestView,
  SessionView,
  VersionsView,
  VersionView,
  WithdrawalView,
} from "../../../src/user/types.ts";
import { createClient, type Client } from "../shared/api/client.ts";

export type {
  ChoiceDeclaration,
  ChoicesView,
  SessionView,
  StoredEvent,
  VersionsView,
  VersionView,
  WithdrawalView,
};

/** A request as the portal shows it, with the guidance for what the user deletes themselves. */
export type RequestView = PortalRequestView;

/** Where the user API is mounted. */
export const USER_API = "/user/api";

/** What core answers when an identity token is exchanged for a session. */
export type Session = SessionView & { token: string };

/** What the views know of the session: everything but the token. */
export type SessionInfo = Omit<SessionView, "token">;

/** The calls of the privacy portal. */
export interface UserApi {
  choices(): Promise<ChoicesView>;
  /** Records a consent for the declarations switched on, with the proof the page recorded. */
  grant(
    declarations: string[],
    proof: ConsentProof,
  ): Promise<{ id: string; status: string; state: ConsentState }>;
  /**
   * Records a withdrawal. It takes effect at once. The answer says what is left for the user to
   * delete themselves.
   */
  withdraw(declarations: string[]): Promise<WithdrawalView>;
  versions(): Promise<VersionsView>;
  version(number: number): Promise<VersionView>;
  requests(): Promise<RequestView[]>;
  request(id: string): Promise<RequestView>;
  fileRequest(kind: "export" | "erasure", declaration?: string): Promise<RequestView>;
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
    choices: () => client.get("/choices"),
    grant: (declarations, proof) => client.post("/consents", { declarations, proof }),
    withdraw: (declarations) => client.post("/withdrawals", { declarations }),
    versions: () => client.get("/versions"),
    version: (number) => client.get(`/versions/${number}`),
    requests: async () => (await client.get<{ requests: RequestView[] }>("/requests")).requests,
    request: async (request) =>
      (await client.get<{ request: RequestView }>(`/requests/${id(request)}`)).request,
    fileRequest: async (kind, declaration) =>
      (
        await client.post<{ request: RequestView }>("/requests", {
          kind,
          ...(declaration === undefined ? {} : { declaration }),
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
