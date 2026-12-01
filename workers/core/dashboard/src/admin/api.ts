/**
 * The admin API as the admin dashboard calls it. The shapes are core's own: they are imported as
 * types from the modules that answer the requests, never written a second time.
 */
import type {
  CspMode,
  Jurisdiction,
  PolicyObservedResponse,
  PolicyVersion,
  PolicyView,
  REGION_SOURCE,
  RegionRule,
} from "@consentedge/schema";
import type { Ropa, RopaActivity } from "../../../src/admin/ropa.ts";
import type {
  AdminDeletionTask,
  AdminDeletionTasks,
  LogStatus,
  PolicyVersionDetail,
  PolicyVersionSummary,
  ProofInspection,
  SetupStatus,
  WaitingStatus,
} from "../../../src/admin/types.ts";
import type { ArchiveCheck } from "../../../src/archive/types.ts";
import type { RequestView } from "../../../src/requests/types.ts";
import type {
  AppRecord,
  CspViolationRecord,
  DriftRecord,
  EventPage,
  FindingRecord,
  LogVerification,
  RightsSectionSetting,
  StoredComparison,
  WaitingReportRecord,
} from "../../../src/store/types.ts";
import { createClient, type Client } from "../shared/api/client.ts";

export type {
  AdminDeletionTask,
  AdminDeletionTasks,
  AppRecord,
  ArchiveCheck,
  CspViolationRecord,
  DriftRecord,
  EventPage,
  FindingRecord,
  LogStatus,
  LogVerification,
  PolicyVersionDetail,
  PolicyVersionSummary,
  ProofInspection,
  RequestView,
  RightsSectionSetting,
  Ropa,
  RopaActivity,
  SetupStatus,
  StoredComparison,
  WaitingReportRecord,
  WaitingStatus,
};

/** Where the admin API is mounted. */
export const ADMIN_API = "/admin/api";

/** The body of `PUT /setup`. */
export interface SetupInput {
  privacyContact: string;
  variables?: Record<string, string>;
  rightsSections?: RightsSectionSetting[];
}

/** The body of `PUT /apps/:app`. A member left out goes back to its default. */
export interface AppInput {
  jwksUrl: string;
  baseUrl?: string | null;
  gateOrigin?: string | null;
  validity?: string;
  askAgainLead?: string;
  cspMode?: CspMode;
  regionRules?: string[] | null;
  variables?: Record<string, string>;
  privacyContact?: string | null;
}

/** What `GET /apps/:app` answers. */
export interface AppDetail {
  app: AppRecord;
  /** The contact who decides on the app's versions: its own or the deployment's. */
  privacyContact: string | null;
  policy: { inForce: number | null; pending: number | null; latest: number | null };
}

/** What `GET /region-rules` answers. */
export interface RegionRules {
  source: typeof REGION_SOURCE;
  rules: RegionRule[];
}

/** What `GET …/versions/:number/preview` answers. */
export type PolicyPreview =
  | { ok: true; jurisdiction: Jurisdiction; markdown: string; view: PolicyView }
  | { ok: false; jurisdiction: Jurisdiction; missing: string[] };

/** The filters of the findings, drift and violation lists. */
export interface ReportQuery {
  app?: string;
  kind?: string;
  decision?: string;
  limit?: number;
}

/** The filters of the record search. */
export interface EventQuery {
  app?: string;
  subject?: string;
  declaration?: string;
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

/** The filters of the deletion task list. */
export interface TaskQuery {
  app?: string;
  /** `open` or `done`; empty for both. */
  status?: string;
  subject?: string;
  request?: string;
  cursor?: string | null;
}

/** The calls of the admin dashboard. */
export interface AdminApi {
  setup(): Promise<SetupStatus>;
  saveSetup(input: SetupInput): Promise<SetupStatus>;
  apps(): Promise<AppRecord[]>;
  app(id: string): Promise<AppDetail>;
  saveApp(id: string, input: AppInput): Promise<AppRecord>;
  deleteApp(id: string): Promise<void>;
  regionRules(): Promise<RegionRules>;
  /** The versions that wait for a decision, across apps, oldest first. */
  pendingVersions(): Promise<PolicyVersionSummary[]>;
  /** An app's versions, newest first. */
  versions(app: string): Promise<PolicyVersionSummary[]>;
  version(app: string, number: number): Promise<PolicyVersionDetail>;
  preview(
    app: string,
    number: number,
    place?: { country?: string; region?: string },
  ): Promise<PolicyPreview>;
  /** Hands in the policy an administrator wrote for a site without the SDK. */
  author(app: string, content: string): Promise<PolicyObservedResponse>;
  approve(
    app: string,
    number: number,
    input: { variables: Record<string, string>; effectiveAt?: string },
  ): Promise<PolicyVersion>;
  reject(app: string, number: number): Promise<PolicyVersion>;
  findings(query?: ReportQuery): Promise<FindingRecord[]>;
  deleteFinding(key: string): Promise<void>;
  drift(query?: ReportQuery): Promise<DriftRecord[]>;
  deleteDrift(key: string): Promise<void>;
  cspViolations(query?: ReportQuery): Promise<CspViolationRecord[]>;
  events(query: EventQuery): Promise<EventPage>;
  exportSubject(subject: string, app?: string): Promise<{ blob: Blob; filename: string | null }>;
  /** A stored proof of consent, verified again. */
  proof(app: string, id: string): Promise<ProofInspection>;
  requests(query: RequestQuery): Promise<{ requests: RequestView[]; overdue: number }>;
  retryRequest(id: string): Promise<RequestView>;
  completeRequest(id: string): Promise<RequestView>;
  /** The deletion tasks, oldest first: the manual steps a withdrawal or an erasure leaves. */
  deletionTasks(query?: TaskQuery): Promise<AdminDeletionTasks>;
  /** Marks a deletion task done. Only the privacy contact of the task's app may. */
  completeTask(app: string, task: string): Promise<void>;
  /** How many records wait for delivery, at core and at the sites. */
  waiting(): Promise<WaitingStatus>;
  ropa(app?: string): Promise<Ropa>;
  verifyLog(options?: { after?: number; deep?: boolean }): Promise<LogStatus>;
}

const id = encodeURIComponent;
const versions = (app: string): string => `/apps/${id(app)}/policy/versions`;

/** Builds the admin API on a client. */
export function adminApi(client: Client): AdminApi {
  return {
    setup: () => client.get("/setup"),
    saveSetup: (input) => client.put("/setup", input),
    apps: async () => (await client.get<{ apps: AppRecord[] }>("/apps")).apps,
    app: (app) => client.get(`/apps/${id(app)}`),
    saveApp: async (app, input) =>
      (await client.put<{ app: AppRecord }>(`/apps/${id(app)}`, input)).app,
    deleteApp: (app) => client.delete(`/apps/${id(app)}`),
    regionRules: () => client.get("/region-rules"),
    pendingVersions: async () =>
      (await client.get<{ versions: PolicyVersionSummary[] }>("/policy/pending")).versions,
    versions: async (app) =>
      (await client.get<{ versions: PolicyVersionSummary[] }>(versions(app))).versions,
    version: (app, number) => client.get(`${versions(app)}/${number}`),
    preview: (app, number, place = {}) =>
      client.get(`${versions(app)}/${number}/preview`, { ...place }),
    author: (app, content) => client.post(`/apps/${id(app)}/policy/authored`, { content }),
    approve: async (app, number, input) =>
      (await client.post<{ version: PolicyVersion }>(`${versions(app)}/${number}/approve`, input))
        .version,
    reject: async (app, number) =>
      (await client.post<{ version: PolicyVersion }>(`${versions(app)}/${number}/reject`, {}))
        .version,
    findings: async (query = {}) =>
      (await client.get<{ findings: FindingRecord[] }>("/findings", { ...query })).findings,
    deleteFinding: (key) => client.delete(`/findings/${id(key)}`),
    drift: async (query = {}) =>
      (await client.get<{ reports: DriftRecord[] }>("/drift", { ...query })).reports,
    deleteDrift: (key) => client.delete(`/drift/${id(key)}`),
    cspViolations: async (query = {}) =>
      (await client.get<{ violations: CspViolationRecord[] }>("/csp-violations", { ...query }))
        .violations,
    events: (query) => client.get("/events", { ...query }),
    exportSubject: (subject, app) => client.download("/export", { subject, app }),
    proof: (app, record) => client.get(`/apps/${id(app)}/consents/${id(record)}`),
    requests: (query) => client.get("/requests", { ...query }),
    retryRequest: async (request) =>
      (await client.post<{ request: RequestView }>(`/requests/${id(request)}/retry`)).request,
    completeRequest: async (request) =>
      (await client.post<{ request: RequestView }>(`/requests/${id(request)}/complete`)).request,
    deletionTasks: (query = {}) => client.get("/deletion-tasks", { ...query }),
    completeTask: async (app, task) => {
      await client.post(`/apps/${id(app)}/deletion-tasks/${id(task)}/done`, {});
    },
    waiting: () => client.get("/waiting"),
    ropa: (app) => client.get("/ropa", { app }),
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
