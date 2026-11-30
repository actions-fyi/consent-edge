/**
 * Setup of a deployment: the privacy contact, the template variable values and the rights
 * sections (protocol §4, §6; glossary: Privacy contact).
 */
import {
  parseTemplate,
  RightsSectionSettingSchema,
  rightsVariablesOf,
  toTimestamp,
  VariableValuesSchema,
} from "@consentedge/schema";
import { Hono } from "hono";
import * as v from "valibot";
import { forbidden } from "../auth/refusal.ts";
import type { AdminCaller, CoreEnv } from "../env.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import { HttpProblem } from "../http/problem.ts";
import { isContact, loadSettings, sameContact } from "../policy/settings.ts";
import { proposeChangedValues } from "../policy/values.ts";
import type { Store } from "../store/index.ts";
import type { SetupCheck, SetupStatus } from "./types.ts";

export type { SetupCheck, SetupStatus } from "./types.ts";

/** Valibot schema for the identity of a privacy contact: an email address or `sub:<subject>`. */
export const ContactSchema = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(320));

/** Valibot schema for template variable values in settings: at most 200. */
export const VariablesSchema = v.pipe(
  VariableValuesSchema,
  v.check((value) => Object.keys(value).length <= 200, "At most 200 variables"),
);

const RightsSectionSchema = v.pipe(
  RightsSectionSettingSchema,
  v.check(
    (section) => parseTemplate(section.markdown).issues.length === 0,
    "Malformed template tag",
  ),
);

/**
 * Valibot schema for the body of `PUT /admin/api/setup`. The privacy contact is required: the
 * identity the admin sign-in asserts for that person. Their email address; or, where the identity
 * provider sends no verified email, the token's subject written `sub:<subject>`.
 */
export const SetupSchema = v.strictObject({
  privacyContact: ContactSchema,
  variables: v.exactOptional(VariablesSchema),
  rightsSections: v.exactOptional(v.pipe(v.array(RightsSectionSchema), v.maxLength(100))),
});

/** Computes the setup status. */
export async function setupStatus(
  store: Store,
  env: Pick<Env, "CORE_ORIGIN">,
  admin: AdminCaller,
): Promise<SetupStatus> {
  const [settings, apps] = await Promise.all([loadSettings(store), store.listApps()]);
  const checks: SetupCheck[] = [
    {
      id: "privacy_contact",
      ok: settings.privacyContact !== null,
      required: true,
      detail: "Name the privacy contact: the person who approves policy versions.",
    },
    {
      id: "core_origin",
      ok: (env.CORE_ORIGIN ?? "").trim() !== "",
      required: false,
      detail:
        "Set the variable CORE_ORIGIN to core's public origin. Webhooks for versions that come into force on a schedule cannot be signed without it.",
    },
    { id: "apps", ok: apps.length > 0, required: false, detail: "Register an app." },
  ];
  const missing = checks.filter((check) => check.required && !check.ok).map((check) => check.id);
  return {
    complete: missing.length === 0,
    missing,
    checks,
    settings,
    identity: admin.identity,
    isPrivacyContact: isContact(settings.privacyContact, admin),
  };
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** `GET` and `PUT /setup`: the setup status and the deployment settings. */
export function setupRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.get("/setup", async (c) => c.json(await setupStatus(c.var.store, c.env, c.var.admin)));

  routes.put("/setup", async (c) => {
    const input = parseInput(SetupSchema, await jsonBody(c), "settings");
    const { store, admin } = c.var;
    const current = await loadSettings(store);
    const contact = isContact(current.privacyContact, admin);
    // Naming the first privacy contact is open to any administrator. Replacing one is up to the
    // privacy contact, or approval would be worth no more than admin access.
    if (
      current.privacyContact !== null &&
      !sameContact(current.privacyContact, input.privacyContact) &&
      !contact
    ) {
      throw forbidden(
        "not_privacy_contact",
        "Only the current privacy contact can name another one.",
      );
    }
    // Variable values and rights sections decide what the next approved versions say. Once
    // there is a privacy contact, changing them is theirs as well.
    const changesText =
      (input.variables !== undefined && !same(input.variables, current.variables)) ||
      (input.rightsSections !== undefined && !same(input.rightsSections, current.rightsSections));
    if (current.privacyContact !== null && changesText && !contact) {
      throw forbidden(
        "not_privacy_contact",
        "Only the privacy contact changes template variables and rights sections.",
      );
    }
    // A rights section is rendered with the deployment's values as they are (protocol §4). One
    // that names a variable without a value could not be rendered anywhere, so it is not saved.
    const { missing } = rightsVariablesOf(
      input.rightsSections ?? current.rightsSections,
      input.variables ?? current.variables,
    );
    if (missing.length > 0) {
      throw new HttpProblem("invalid_request", {
        detail: "Every variable a rights section uses needs a value in the deployment's variables.",
        extensions: { code: "missing_variables", missing },
      });
    }
    const now = toTimestamp(c.var.deps.now());
    await store.putSetting("privacy_contact", input.privacyContact, now);
    if (input.variables !== undefined) await store.putSetting("variables", input.variables, now);
    if (input.rightsSections !== undefined) {
      await store.putSetting("rights_sections", input.rightsSections, now);
    }
    // A value an approved version uses has changed: the same text waits for approval again.
    if (input.variables !== undefined && !same(input.variables, current.variables)) {
      const settings = await loadSettings(store);
      const context = {
        store,
        queue: c.env.WEBHOOK_QUEUE,
        now: c.var.deps.now(),
        origin: c.var.config.origin,
      };
      for (const app of await store.listApps()) await proposeChangedValues(context, app, settings);
    }
    return c.json(await setupStatus(store, c.env, admin));
  });

  return routes;
}
