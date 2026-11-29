import { expect, test } from "vitest";
import { readConfig } from "../src/config.ts";
// The deploy step's logic is plain JavaScript without Node APIs, so it runs here as well.
import { DeployConfigError, deploymentConfig, parseJsonc } from "../scripts/deploy-config.mjs";
import wranglerJsonc from "../wrangler.jsonc?raw";

const generic = parseJsonc(wranglerJsonc);
const DATABASE = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

test("the generic configuration carries no deployment value", () => {
  expect(generic.d1_databases[0]?.database_id).toBe("00000000-0000-0000-0000-000000000000");
  expect(generic.kv_namespaces[0]?.id).toBe("0".repeat(32));
  expect(generic.routes).toBeUndefined();
  expect(generic.vars["CORE_ORIGIN"]).toBe("");
  expect(generic.vars["ADMIN_JWT_ISSUER"]).toBe("");
  expect(generic.observability.logs.invocation_logs).toBe(false);
});

test("JSON with comments and trailing commas is read; strings are left alone", () => {
  expect(
    parseJsonc(`{
      // a comment with "quotes" and https://example.org
      "url": "https://example.org/a//b", /* block
      comment */ "list": [1, 2, ],
      "text": "a, ] and // inside \\" a string",
    }`),
  ).toEqual({
    url: "https://example.org/a//b",
    list: [1, 2],
    text: 'a, ] and // inside " a string',
  });
});

test("the deploy step refuses to run without a D1 database ID", () => {
  for (const variables of [
    {},
    { CONSENTEDGE_D1_DATABASE_ID: "  " },
    { CONSENTEDGE_D1_DATABASE_ID: "consentedge" },
    // The placeholder of the generic file is not a database either.
    { CONSENTEDGE_D1_DATABASE_ID: "00000000-0000-0000-0000-000000000000" },
  ]) {
    expect(() => deploymentConfig(generic, variables)).toThrow(DeployConfigError);
  }
  expect(() => deploymentConfig(generic, {})).toThrow(/jurisdiction/);
});

test("with only the database ID set, a fork deploys with defaults", () => {
  const config = deploymentConfig(generic, { CONSENTEDGE_D1_DATABASE_ID: DATABASE, PATH: "/bin" });
  expect(config.name).toBe("consentedge-core");
  expect(config.d1_databases).toEqual([
    {
      binding: "DB",
      database_name: "consentedge",
      database_id: DATABASE,
      migrations_dir: "drizzle",
    },
  ]);
  // No placeholder is deployed: Wrangler provisions the cache namespace.
  expect(config.kv_namespaces).toEqual([{ binding: "CACHE" }]);
  expect(config.routes).toBeUndefined();
  // Variables set on the Worker are kept; none is overwritten with a default.
  expect(config.keep_vars).toBe(true);
  expect(config.vars).toEqual({});
  expect(config.triggers).toEqual(generic.triggers);
  expect(config.durable_objects).toEqual(generic.durable_objects);
  expect(config.secrets).toEqual({ required: ["SIGNING_KEY"] });
  // The generic configuration object is not changed.
  expect(generic.vars["SKEW_WINDOW_SECONDS"]).toBe("300");
});

test("build variables name the deployment's resources, routes and Worker variables", () => {
  const config = deploymentConfig(generic, {
    CONSENTEDGE_D1_DATABASE_ID: DATABASE,
    CONSENTEDGE_D1_DATABASE_NAME: "consent-eu",
    CONSENTEDGE_KV_NAMESPACE_ID: "a".repeat(32),
    CONSENTEDGE_R2_BUCKET: "consent-archive-eu",
    CONSENTEDGE_QUEUE: "consent-hooks",
    CONSENTEDGE_WORKER_NAME: "consent",
    CONSENTEDGE_ROUTES: "Consent.example.org, consent-admin.example.org",
    CONSENTEDGE_VAR_CORE_ORIGIN: "https://consent.example.org",
    CONSENTEDGE_VAR_ADMIN_HOSTNAME: "consent-admin.example.org",
  });
  expect(config).toMatchObject({
    name: "consent",
    d1_databases: [{ database_name: "consent-eu", database_id: DATABASE }],
    kv_namespaces: [{ binding: "CACHE", id: "a".repeat(32) }],
    r2_buckets: [{ binding: "ARCHIVE", bucket_name: "consent-archive-eu" }],
    queues: {
      producers: [
        { binding: "WEBHOOK_QUEUE", queue: "consent-hooks" },
        { binding: "WEBHOOK_DLQ", queue: "consent-hooks-dlq" },
      ],
      consumers: [
        { queue: "consent-hooks", dead_letter_queue: "consent-hooks-dlq", max_retries: 8 },
      ],
    },
    routes: [
      { pattern: "consent.example.org", custom_domain: true },
      { pattern: "consent-admin.example.org", custom_domain: true },
    ],
    vars: {
      CORE_ORIGIN: "https://consent.example.org",
      ADMIN_HOSTNAME: "consent-admin.example.org",
    },
  });
});

test("build variables that make no sense are refused", () => {
  const base = { CONSENTEDGE_D1_DATABASE_ID: DATABASE };
  for (const bad of [
    { CONSENTEDGE_KV_NAMESPACE_ID: "short" },
    { CONSENTEDGE_WORKER_NAME: "Not A Name" },
    { CONSENTEDGE_ROUTES: "https://consent.example.org/path" },
    { CONSENTEDGE_VAR_NO_SUCH_VARIABLE: "1" },
  ]) {
    expect(() => deploymentConfig(generic, { ...base, ...bad }), JSON.stringify(bad)).toThrow(
      DeployConfigError,
    );
  }
});

test("core has a default for every variable the deployment leaves unset", () => {
  const config = readConfig({} as never, "https://consent.example.org/v1/events");
  expect(config).toEqual({
    origin: "https://consent.example.org",
    skewWindowMs: 300_000,
    entitlementTokenTtlSec: 60,
    jwksCacheTtlSec: 300,
    userSessionTtlSec: 900,
    admin: null,
    adminHostname: null,
    ci: {
      issuer: "https://token.actions.githubusercontent.com",
      audience: "https://consent.example.org",
      jwksUrl: "https://token.actions.githubusercontent.com/.well-known/jwks",
    },
    archiveAfterDays: 0,
  });
  expect(
    readConfig(
      {
        CORE_ORIGIN: "",
        SKEW_WINDOW_SECONDS: "",
        ENTITLEMENT_TOKEN_TTL_SECONDS: "",
        JWKS_CACHE_TTL_SECONDS: "",
        ADMIN_JWT_ISSUER: "https://team.cloudflareaccess.com/",
        ADMIN_JWT_AUDIENCE: "aud-tag",
        ADMIN_JWKS_URL: "https://team.cloudflareaccess.com/cdn-cgi/access/certs",
        ADMIN_HOSTNAME: "Admin.Example.org",
        CI_OIDC_ISSUER: "https://ghe.example/_services/token",
        CI_OIDC_AUDIENCE: "consentedge",
        ARCHIVE_AFTER_DAYS: "365",
        USER_SESSION_TTL_SECONDS: "5",
      },
      "https://x.example/",
    ),
  ).toMatchObject({
    admin: {
      issuer: "https://team.cloudflareaccess.com",
      audience: "aud-tag",
      jwksUrl: "https://team.cloudflareaccess.com/cdn-cgi/access/certs",
    },
    adminHostname: "admin.example.org",
    ci: {
      issuer: "https://ghe.example/_services/token",
      audience: "consentedge",
      jwksUrl: "https://ghe.example/_services/token/.well-known/jwks",
    },
    archiveAfterDays: 365,
    // Never shorter than a minute.
    userSessionTtlSec: 60,
  });
});
