// Turns the generic wrangler.jsonc into the configuration of one deployment, from CONSENTEDGE_*
// build variables (architecture, "Deployment"). Pure functions: no file system, no process, so
// the tests can call them.

/** The build variables the deploy step reads. */
export const BUILD_VARIABLES = {
  CONSENTEDGE_D1_DATABASE_ID:
    "ID of the D1 database. Required: create it with a jurisdiction first.",
  CONSENTEDGE_D1_DATABASE_NAME: "Name of the D1 database. Default: consentedge.",
  CONSENTEDGE_KV_NAMESPACE_ID:
    "ID of the KV namespace for caches. Default: provisioned by Wrangler.",
  CONSENTEDGE_R2_BUCKET: "Name of the R2 bucket for the archive. Default: consentedge-archive.",
  CONSENTEDGE_QUEUE:
    "Name of the webhook queue; its dead-letter queue adds -dlq. Default: consentedge-webhooks.",
  CONSENTEDGE_WORKER_NAME: "Name of the Worker. Default: consentedge-core.",
  CONSENTEDGE_ROUTES:
    "Custom domains, separated by commas, e.g. consent.example.org,consent-admin.example.org.",
  CONSENTEDGE_PLUGINS: "Module specifiers of plugins to build in, separated by commas.",
  "CONSENTEDGE_VAR_<NAME>": "Sets the Worker variable <NAME>, e.g. CONSENTEDGE_VAR_CORE_ORIGIN.",
};

/** Thrown when the build variables do not describe a deployment. */
export class DeployConfigError extends Error {
  name = "DeployConfigError";
}

/** Parses JSON with comments and trailing commas, as wrangler.jsonc is written. */
export function parseJsonc(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      out += char;
      if (char === "\\") out += text[++i] ?? "";
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i === -1) break;
      i++;
    } else {
      out += char;
    }
  }
  // A comma before a closing bracket, outside strings, is a trailing comma.
  let clean = "";
  inString = false;
  for (let i = 0; i < out.length; i++) {
    const char = out[i];
    if (inString) {
      clean += char;
      if (char === "\\") clean += out[++i] ?? "";
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    if (char === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") continue;
    }
    clean += char;
  }
  return JSON.parse(clean);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLACEHOLDER_DATABASE = "00000000-0000-0000-0000-000000000000";
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const VARIABLE_PREFIX = "CONSENTEDGE_VAR_";

function value(variables, name) {
  const raw = variables[name];
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : undefined;
}

function named(variables, name, fallback) {
  const given = value(variables, name) ?? fallback;
  if (!NAME.test(given)) throw new DeployConfigError(`${name} is not a valid name: ${given}`);
  return given;
}

/**
 * The configuration of one deployment: the generic configuration with the deployment's own
 * resources.
 *
 * - Refuses to go on without CONSENTEDGE_D1_DATABASE_ID: a database Wrangler creates on its own
 *   has no jurisdiction.
 * - Worker variables are not written from the generic file. Only CONSENTEDGE_VAR_<NAME> build
 *   variables are, and `keep_vars` keeps whatever the deployer set on the Worker itself. Core
 *   has a default for every variable.
 * - Without CONSENTEDGE_KV_NAMESPACE_ID the placeholder ID is removed, so Wrangler provisions the
 *   namespace.
 */
export function deploymentConfig(generic, variables) {
  const databaseId = value(variables, "CONSENTEDGE_D1_DATABASE_ID");
  if (databaseId === undefined) {
    throw new DeployConfigError(
      "CONSENTEDGE_D1_DATABASE_ID is not set. Create the D1 database yourself, with the " +
        "jurisdiction your records must stay in (wrangler d1 create consentedge --jurisdiction=eu), " +
        "and set its ID as a build variable. A database created automatically has no jurisdiction.",
    );
  }
  if (!UUID.test(databaseId) || databaseId === PLACEHOLDER_DATABASE) {
    throw new DeployConfigError("CONSENTEDGE_D1_DATABASE_ID is not the ID of a D1 database.");
  }
  const config = structuredClone(generic);
  delete config.$schema;
  config.name = named(variables, "CONSENTEDGE_WORKER_NAME", generic.name);

  const [database] = config.d1_databases;
  database.database_id = databaseId;
  database.database_name = named(variables, "CONSENTEDGE_D1_DATABASE_NAME", database.database_name);

  const [cache] = config.kv_namespaces;
  const namespace = value(variables, "CONSENTEDGE_KV_NAMESPACE_ID");
  if (namespace === undefined) delete cache.id;
  else if (/^[0-9a-f]{32}$/i.test(namespace)) cache.id = namespace;
  else throw new DeployConfigError("CONSENTEDGE_KV_NAMESPACE_ID is not the ID of a KV namespace.");

  const [bucket] = config.r2_buckets;
  bucket.bucket_name = named(variables, "CONSENTEDGE_R2_BUCKET", bucket.bucket_name);

  const queue = named(variables, "CONSENTEDGE_QUEUE", "consentedge-webhooks");
  const deadLetters = `${queue}-dlq`;
  for (const producer of config.queues.producers) {
    producer.queue = producer.binding === "WEBHOOK_DLQ" ? deadLetters : queue;
  }
  for (const consumer of config.queues.consumers) {
    // The consumer of the webhook queue names the dead-letter queue; the other one consumes it.
    if (consumer.dead_letter_queue === undefined) {
      consumer.queue = deadLetters;
    } else {
      consumer.queue = queue;
      consumer.dead_letter_queue = deadLetters;
    }
  }

  const routes = (value(variables, "CONSENTEDGE_ROUTES") ?? "")
    .split(/[\s,]+/)
    .filter((host) => host !== "")
    .map((host) => host.toLowerCase());
  for (const host of routes) {
    if (!HOSTNAME.test(host))
      throw new DeployConfigError(`CONSENTEDGE_ROUTES: not a hostname: ${host}`);
  }
  if (routes.length > 0) {
    config.routes = routes.map((pattern) => ({ pattern, custom_domain: true }));
  }

  config.keep_vars = true;
  config.vars = {};
  for (const [name, raw] of Object.entries(variables)) {
    if (!name.startsWith(VARIABLE_PREFIX) || typeof raw !== "string") continue;
    const variable = name.slice(VARIABLE_PREFIX.length);
    if (!(variable in generic.vars)) {
      throw new DeployConfigError(`${name}: core has no variable ${variable}.`);
    }
    config.vars[variable] = raw;
  }
  return config;
}
