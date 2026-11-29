/**
 * Setup of a deployment (scope: "Privacy contact: named in setup; required before the setup
 * banner clears").
 */
import { LocaleSchema, RegionSchema } from "@consentedge/schema";
import { Hono } from "hono";
import * as v from "valibot";
import { forbidden } from "../auth/refusal.ts";
import type { AdminCaller, CoreEnv } from "../env.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import { isPrivacyContact, loadSettings } from "../policy/settings.ts";
import { VARIABLE_NAME } from "../policy/template.ts";
import type { Store } from "../store/index.ts";
import type { SetupCheck, SetupStatus } from "./types.ts";

export type { SetupCheck, SetupStatus } from "./types.ts";

function distinctList<S extends v.GenericSchema<string>>(item: S) {
  return v.pipe(
    v.array(item),
    v.minLength(1),
    v.maxLength(50),
    v.check((values: string[]) => new Set(values).size === values.length, "Must be distinct"),
  );
}

/**
 * Valibot schema for the body of `PUT /admin/api/setup`. The privacy contact is required: the
 * identity the admin sign-in asserts for that person. Their email address; or, where the identity
 * provider sends no verified email, the token's subject written `sub:<subject>`.
 */
export const SetupSchema = v.strictObject({
  privacyContact: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(320)),
  locales: v.exactOptional(distinctList(LocaleSchema)),
  regions: v.exactOptional(distinctList(RegionSchema)),
  variables: v.exactOptional(
    v.pipe(
      v.record(
        v.pipe(v.string(), v.regex(VARIABLE_NAME, "Expected a name such as controller.name")),
        v.pipe(v.string(), v.maxLength(2000)),
      ),
      v.check((value) => Object.keys(value).length <= 200, "At most 200 variables"),
      v.check((value) => !("app.id" in value), "app.id is set by core"),
    ),
  ),
});

/** Computes the setup status. */
export async function setupStatus(
  store: Store,
  env: Pick<Env, "CORE_ORIGIN">,
  admin: AdminCaller,
): Promise<SetupStatus> {
  const { identity } = admin;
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
        "Set the variable CORE_ORIGIN to core's public origin. Webhooks for scheduled publications cannot be signed without it.",
    },
    { id: "apps", ok: apps.length > 0, required: false, detail: "Register an app." },
  ];
  const missing = checks.filter((check) => check.required && !check.ok).map((check) => check.id);
  return {
    complete: missing.length === 0,
    missing,
    checks,
    settings,
    identity,
    isPrivacyContact: isPrivacyContact(settings, admin),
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
    const { store } = c.var;
    const { admin } = c.var;
    const current = await loadSettings(store);
    // Naming the first privacy contact is open to any administrator. Replacing one is up to the
    // privacy contact, or approval would be worth no more than admin access.
    if (
      current.privacyContact !== null &&
      current.privacyContact.toLowerCase() !== input.privacyContact.toLowerCase() &&
      !isPrivacyContact(current, admin)
    ) {
      throw forbidden(
        "not_privacy_contact",
        "Only the current privacy contact can name another one.",
      );
    }
    // Locales, regions and template variables decide what the next policy versions say and
    // which exist. Once there is a privacy contact, changing them is theirs as well.
    const changesText =
      (input.locales !== undefined && !same(input.locales, current.locales)) ||
      (input.regions !== undefined && !same(input.regions, current.regions)) ||
      (input.variables !== undefined && !same(input.variables, current.variables));
    if (current.privacyContact !== null && changesText && !isPrivacyContact(current, admin)) {
      throw forbidden(
        "not_privacy_contact",
        "Only the privacy contact changes locales, regions and template variables.",
      );
    }
    const now = new Date(c.var.deps.now()).toISOString();
    await store.putSetting("privacy_contact", input.privacyContact, now);
    if (input.locales !== undefined) await store.putSetting("locales", input.locales, now);
    if (input.regions !== undefined) await store.putSetting("regions", input.regions, now);
    if (input.variables !== undefined) await store.putSetting("variables", input.variables, now);
    return c.json(await setupStatus(store, c.env, admin));
  });

  return routes;
}
