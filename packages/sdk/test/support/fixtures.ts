/**
 * What the tests share: a manifest as the CLI would generate it, and a harness that wires an SDK
 * instance to the real local D1 database and to the stand-in for core.
 */
import {
  asHash,
  exportPrivateJwk,
  exportPublicJwk,
  generateEd25519KeyPair,
  hashSection,
  normalizeSectionText,
  type Ed25519PrivateJwk,
  type Hash,
  type Manifest,
} from "@consentedge/schema";
import { env } from "cloudflare:workers";
import {
  createConsentedge,
  type BackgroundError,
  type Consentedge,
  type ConsentedgeOptions,
  type Generated,
} from "../../src/index.ts";
import { CoreDouble } from "./core-double.ts";

export const APP = "example";
export const CORE_ORIGIN = "https://core.test";
export const APP_BASE = "https://app.test/consentedge";

export const ALICE = "person:example/alice";
export const BOB = "person:example/bob";
export const ACME = "org:example/acme";

export const NEWSLETTER = "example/newsletter";
export const SUMMARIES = "example/ai-summaries";
export const ACCOUNT = "example/account";
export const ANALYTICS = "example/analytics";
export const BILLING = "example/billing";
export const ORG_DATA = "example/org-data";

const SECTION_TEXT: Record<string, string> = {
  newsletter: "We send you our newsletter.\r\n",
  summaries: "We summarise your commits with an AI service.",
  account: "We keep your account.",
};

/** Builds the module the CLI's `build` step would emit. */
export async function generate(
  revisions: Partial<Record<string, number>> = {},
): Promise<Generated> {
  const sections: Record<Hash, string> = {};
  const section = async (name: string): Promise<{ path: string; hash: Hash }> => {
    const text = SECTION_TEXT[name] ?? "";
    const hash = await hashSection(text);
    sections[hash] = normalizeSectionText(text);
    return { path: `sections/${name}.md`, hash };
  };
  const manifest: Manifest = {
    v: 0,
    app: APP,
    commit: "4f1c2ab",
    purposes: [
      {
        id: NEWSLETTER,
        class: "personal",
        owner: "person",
        instrument: "consent",
        optional: true,
        revision: revisions[NEWSLETTER] ?? 1,
        data: { "contact.email": ["collect", "store", "use"] },
        recipients: [],
        retention: "P30D",
        routes: ["/api/newsletter/*"],
        section: await section("newsletter"),
      },
      {
        id: SUMMARIES,
        class: "confidential",
        owner: "organisation",
        instrument: "consent",
        optional: true,
        revision: revisions[SUMMARIES] ?? 1,
        data: { "repo.commit_titles": ["collect", "use", "share"], "repo.summary": ["store"] },
        recipients: ["anthropic"],
        retention: "P90D",
        routes: ["/api/summaries/*"],
        section: await section("summaries"),
      },
      {
        id: ACCOUNT,
        class: "personal",
        owner: "person",
        instrument: "contract",
        optional: false,
        revision: 1,
        data: { "account.name": ["collect", "store"], "contact.email": ["collect", "store"] },
        recipients: [],
        routes: ["/api/account"],
        section: await section("account"),
      },
      {
        id: ANALYTICS,
        class: "personal",
        owner: "person",
        instrument: "legitimate_interest",
        optional: false,
        revision: 1,
        data: { "usage.events": ["store"] },
        recipients: [],
      },
      {
        id: BILLING,
        class: "personal",
        owner: "person",
        instrument: "legal_obligation",
        optional: false,
        revision: 1,
        data: { "billing.invoices": ["store"] },
        recipients: [],
      },
      {
        id: ORG_DATA,
        class: "confidential",
        owner: "organisation",
        instrument: "confidentiality_terms",
        optional: false,
        revision: 1,
        data: { "repo.settings": ["store"] },
        recipients: [],
      },
    ],
    stores: [
      { id: "d1:newsletter", subjectKey: "user_id", items: { "contact.email": [NEWSLETTER] } },
      { id: "d1:summaries", subjectKey: "installation_id", items: { "repo.summary": [SUMMARIES] } },
      {
        id: "d1:profile",
        subjectKey: "user_id",
        items: { "account.name": [ACCOUNT], "contact.email": [ACCOUNT, NEWSLETTER] },
      },
    ],
    lowering: [],
    features: [{ id: "digest", purposes: [NEWSLETTER, SUMMARIES] }],
  };
  return { manifest, sections };
}

/** A clock the tests move by hand. */
export interface Clock {
  ms: number;
  now: () => number;
  advance(ms: number): void;
}

/** Everything one test needs. */
export interface Harness {
  ce: Consentedge;
  core: CoreDouble;
  clock: Clock;
  generated: Generated;
  db: D1Database;
  /** The prefix of this harness's tables: each harness has its own. */
  prefix: string;
  signingKey: Ed25519PrivateJwk;
  errors: BackgroundError[];
  /** Creates another SDK instance on the same tables, as a second isolate would. */
  another(overrides?: Partial<ConsentedgeOptions>): Consentedge;
  /** The options the SDK instance was created with. */
  options: ConsentedgeOptions;
}

let counter = 0;

/** A fixed policy hash for the documents of the tests. */
export const POLICY = asHash(`sha256:${"e".repeat(64)}`);

/**
 * Creates a harness: an app key, a core double that knows the key, and an SDK on its own tables
 * in the real local D1 database. Unless `publish` is `false`, core has the manifest published.
 */
export async function harness(
  overrides: Partial<ConsentedgeOptions> & { publish?: boolean } = {},
): Promise<Harness> {
  const { publish = true, ...optionOverrides } = overrides;
  const clock: Clock = {
    ms: Date.parse("2026-11-29T10:00:00.000Z"),
    now: () => clock.ms,
    advance(ms) {
      clock.ms += ms;
    },
  };
  const keys = await generateEd25519KeyPair();
  const signingKey = await exportPrivateJwk(keys.privateKey);
  const publicJwk = await exportPublicJwk(keys.publicKey);
  const core = await CoreDouble.create({
    app: APP,
    origin: CORE_ORIGIN,
    appJwks: () => Promise.resolve({ keys: [publicJwk] }),
    now: clock.now,
  });
  const generated = optionOverrides.generated ?? (await generate());
  if (publish) await core.publish(generated.manifest);
  const errors: BackgroundError[] = [];
  const prefix = `t${++counter}_${crypto.randomUUID().slice(0, 8)}_`;
  const options: ConsentedgeOptions = {
    generated,
    app: APP,
    coreUrl: CORE_ORIGIN,
    signingKey,
    db: env.DB,
    tablePrefix: prefix,
    fetch: core.fetch,
    now: clock.now,
    onError: (failure) => errors.push(failure),
    ...optionOverrides,
  };
  return {
    ce: createConsentedge(options),
    core,
    clock,
    generated,
    db: env.DB,
    prefix,
    signingKey,
    errors,
    options,
    another: (more = {}) => createConsentedge({ ...options, ...more }),
  };
}

/** An `erase` callback for a store the test is not about, so that every declared store has one. */
export const ERASES_NOTHING = { erase: (): Promise<void> => Promise.resolve() };
