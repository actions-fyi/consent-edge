/**
 * The admin API as the admin dashboard calls it. The shapes are core's own: they are imported as
 * types from the modules that answer the requests, never written a second time.
 */
import type { CiTrustRule, Tier } from "@consentedge/schema";
import type {
  LogStatus,
  PlacementView,
  PolicyVersionDetail,
  PurposeView,
  SetupStatus,
} from "../../../src/admin/types.ts";
import type { Ropa } from "../../../src/admin/ropa.ts";
import type { ArchiveCheck } from "../../../src/archive/types.ts";
import type { RequestView } from "../../../src/requests/types.ts";
import type {
  AppRecord,
  EventPage,
  LogVerification,
  PolicyVersionRow,
} from "../../../src/store/types.ts";
import { createClient, type Client } from "../shared/api/client.ts";

export type {
  AppRecord,
  ArchiveCheck,
  EventPage,
  LogStatus,
  LogVerification,
  PlacementView,
  PolicyVersionDetail,
  PolicyVersionRow,
  PurposeView,
  RequestView,
  Ropa,
  SetupStatus,
};

/** Where the admin API is mounted. */
export const ADMIN_API = "/admin/api";

/** The body of `PUT /setup`. */
export interface SetupInput {
  privacyContact: string;
  locales?: string[];
  regions?: string[];
  variables?: Record<string, string>;
}

/** The body of `PUT /apps/:app`. */
export interface AppInput {
  jwksUrl: string;
  baseUrl?: string | null;
  ciTrust?: CiTrustRule[];
}

/** The body of `POST /sections` and `PUT /sections/:id`. */
export interface SectionInput {
  document: string;
  text: string;
  owner?: "deployer" | "catalogue";
  app?: string | null;
  locale?: string | null;
  regions?: string[] | null;
  position?: "before" | "after";
  sort?: number;
}

/** The filters of the record search. */
export interface EventQuery {
  app?: string;
  subject?: string;
  purpose?: string;
  type?: string;
  from?: string | undefined;
  to?: string | undefined;
  limit?: number;
  cursor?: number | null;
}

/** The filters of the request list. */
export interface RequestQuery {
  app?: string;
  subject?: string;
  status?: string;
  open?: boolean;
  overdue?: boolean;
}

/** The calls of the admin dashboard. */
export interface AdminApi {
  setup(): Promise<SetupStatus>;
  saveSetup(input: SetupInput): Promise<SetupStatus>;
  apps(): Promise<AppRecord[]>;
  saveApp(id: string, input: AppInput): Promise<AppRecord>;
  deleteApp(id: string): Promise<void>;
  purposes(): Promise<PurposeView[]>;
  setPurpose(purpose: string, enabled: boolean): Promise<void>;
  sections(): Promise<PlacementView[]>;
  saveSection(id: string | null, input: SectionInput): Promise<PlacementView>;
  deleteSection(id: string): Promise<void>;
  assemble(app: string, tier: Tier, effectiveAt?: string): Promise<PolicyVersionRow[]>;
  policyVersions(filter: { app?: string; state?: string }): Promise<PolicyVersionRow[]>;
  policyVersion(id: string): Promise<PolicyVersionDetail>;
  approve(id: string): Promise<PolicyVersionRow>;
  reject(id: string): Promise<PolicyVersionRow>;
  publish(): Promise<string[]>;
  events(query: EventQuery): Promise<EventPage>;
  exportSubject(subject: string, app?: string): Promise<{ blob: Blob; filename: string | null }>;
  requests(query: RequestQuery): Promise<{ requests: RequestView[]; overdue: number }>;
  retryRequest(id: string): Promise<RequestView>;
  completeRequest(id: string): Promise<RequestView>;
  ropa(): Promise<Ropa>;
  verifyLog(options?: { after?: number; deep?: boolean }): Promise<LogStatus>;
}

const id = encodeURIComponent;

/** Builds the admin API on a client. */
export function adminApi(client: Client): AdminApi {
  return {
    setup: () => client.get("/setup"),
    saveSetup: (input) => client.put("/setup", input),
    apps: async () => (await client.get<{ apps: AppRecord[] }>("/apps")).apps,
    saveApp: async (app, input) =>
      (await client.put<{ app: AppRecord }>(`/apps/${id(app)}`, input)).app,
    deleteApp: (app) => client.delete(`/apps/${id(app)}`),
    purposes: async () => (await client.get<{ purposes: PurposeView[] }>("/purposes")).purposes,
    setPurpose: async (purpose, enabled) => {
      await client.put("/purposes", { purpose, enabled });
    },
    sections: async () => (await client.get<{ sections: PlacementView[] }>("/sections")).sections,
    saveSection: async (section, input) =>
      (section === null
        ? await client.post<{ section: PlacementView }>("/sections", input)
        : await client.put<{ section: PlacementView }>(`/sections/${id(section)}`, input)
      ).section,
    deleteSection: (section) => client.delete(`/sections/${id(section)}`),
    assemble: async (app, tier, effectiveAt) =>
      (
        await client.post<{ policyVersions: PolicyVersionRow[] }>(
          `/apps/${id(app)}/policy-versions`,
          { tier, ...(effectiveAt === undefined ? {} : { effectiveAt }) },
        )
      ).policyVersions,
    policyVersions: async (filter) =>
      (await client.get<{ policyVersions: PolicyVersionRow[] }>("/policy-versions", filter))
        .policyVersions,
    policyVersion: async (version) =>
      (await client.get<{ policyVersion: PolicyVersionDetail }>(`/policy-versions/${id(version)}`))
        .policyVersion,
    approve: async (version) =>
      (
        await client.post<{ policyVersion: PolicyVersionRow }>(
          `/policy-versions/${id(version)}/approve`,
        )
      ).policyVersion,
    reject: async (version) =>
      (
        await client.post<{ policyVersion: PolicyVersionRow }>(
          `/policy-versions/${id(version)}/reject`,
        )
      ).policyVersion,
    publish: async () => (await client.post<{ published: string[] }>("/publish")).published,
    events: (query) => client.get("/events", { ...query }),
    exportSubject: (subject, app) => client.download("/export", { subject, app }),
    requests: (query) => client.get("/requests", { ...query }),
    retryRequest: async (request) =>
      (await client.post<{ request: RequestView }>(`/requests/${id(request)}/retry`)).request,
    completeRequest: async (request) =>
      (await client.post<{ request: RequestView }>(`/requests/${id(request)}/complete`)).request,
    ropa: () => client.get("/ropa"),
    verifyLog: (options = {}) =>
      client.get("/log/verify", {
        after: options.after,
        archive: options.deep === true ? "deep" : undefined,
      }),
  };
}

/** The admin API on core's own origin, with the given headers on every call. */
export function connect(headers: () => Record<string, string>): AdminApi {
  return adminApi(createClient({ base: ADMIN_API, headers }));
}
