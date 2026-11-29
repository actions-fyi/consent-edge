/**
 * The example shop: a small Worker that shows the whole integration of an app with consentedge.
 *
 * Read it top to bottom. Every route that touches personal data asks the SDK first, from the
 * shop's own database; none of them calls core. Core is reached only in the background
 * (`scheduled`) and reaches the shop through the endpoints mounted under `/consentedge`.
 */
import { PROBLEM_CONTENT_TYPE, problem, type ProblemCode } from "@consentedge/schema";
import {
  ConsentedgeError,
  InvalidEventError,
  NotEntitledError,
  RecordRefusedError,
  StorageRefusedError,
  UnknownDeclarationError,
  type PendingPrompt,
} from "@consentedge/sdk";
import { Hono, type Context } from "hono";
import * as v from "valibot";
import { APP, consent, CONSENTEDGE_PATH, PURPOSE } from "./consent.ts";
import generated from "./consentedge.generated.ts";
import { ensureSchema, personData, teamNotes } from "./data.ts";
import { sessionOf, signIn, SignInSchema, type Session } from "./session.ts";

type ShopEnv = { Bindings: Env; Variables: { session: Session } };
type Ctx = Context<ShopEnv>;

/** The locale and region the shop shows its documents in. */
const VARIANT = { locale: "en", region: "EU" } as const;

const app = new Hono<ShopEnv>();

function fail(code: ProblemCode, detail?: string, extensions?: Record<string, unknown>): Response {
  const document = problem(code, {
    ...(detail === undefined ? {} : { detail }),
    ...(extensions === undefined ? {} : { extensions }),
  });
  return new Response(JSON.stringify(document), {
    status: document.status,
    headers: { "content-type": PROBLEM_CONTENT_TYPE },
  });
}

async function body<S extends v.GenericSchema>(c: Ctx, schema: S): Promise<v.InferOutput<S>> {
  const parsed = v.safeParse(schema, await c.req.json().catch(() => null));
  if (!parsed.success) throw new InvalidBody();
  return parsed.output;
}

class InvalidBody extends Error {}

// What the SDK refuses becomes a 403 that names the purpose and the reason, never the subject.
app.onError((error) => {
  if (error instanceof InvalidBody) return fail("invalid_request");
  if (error instanceof NotEntitledError) {
    return fail("forbidden", undefined, { purpose: error.purpose, reason: error.reason });
  }
  if (error instanceof StorageRefusedError) {
    return fail("forbidden", undefined, { store: error.store, refusals: error.refusals });
  }
  if (error instanceof UnknownDeclarationError) return fail("conflict", error.message);
  // A record the SDK refuses: a consent too soon after a withdrawal, to a purpose that is
  // switched off, or one that is not the customer's to give.
  if (error instanceof RecordRefusedError) {
    return fail("conflict", error.message, {
      code: error.code,
      ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
    });
  }
  if (error instanceof InvalidEventError) return fail("invalid_request", error.message);
  if (error instanceof ConsentedgeError) return fail("internal");
  return fail("internal");
});

// ---------------------------------------------------------------------------------------------
// 1. What core calls: webhooks, export, erase, request status, and the app's public keys.
//    The SDK verifies core's signature on each of them. Pass the execution context so that a
//    sync started by a webhook can finish after the response.
// ---------------------------------------------------------------------------------------------
app.all(`${CONSENTEDGE_PATH}/*`, (c) =>
  consent(c.env).handler({ basePath: CONSENTEDGE_PATH })(c.req.raw, c.executionCtx),
);

app.get("/", async (c) =>
  c.json({ name: "consentedge-example-app", app: APP, consentedge: await consent(c.env).status() }),
);

// A finished export, opened with the key from its download link.
app.get("/exports/:request", async (c) => {
  await ensureSchema(c.env.DB);
  const row = await c.env.DB.prepare(
    "SELECT body FROM exports WHERE request = ? AND key = ? AND expires_at > ?",
  )
    .bind(c.req.param("request"), c.req.query("key") ?? "", new Date().toISOString())
    .first<{ body: string }>();
  if (!row) return fail("not_found");
  return new Response(row.body, {
    headers: {
      "content-type": "application/json",
      "content-disposition": `attachment; filename="export-${c.req.param("request")}.json"`,
      "cache-control": "no-store",
    },
  });
});

// ---------------------------------------------------------------------------------------------
// 2. Sign-in, and what the customer has to be asked or shown.
// ---------------------------------------------------------------------------------------------

/**
 * The pending prompts of a session: the person's own, and for an administrator of a company the
 * documents the company has yet to accept for its own data.
 */
async function prompts(c: Ctx, session: Session): Promise<PendingPrompt[]> {
  const ce = consent(c.env);
  const own = await ce.pendingPrompts(session.person, VARIANT);
  if (session.org === undefined || !session.orgAdmin) return own;
  const organisationPurposes = new Set(
    generated.manifest.purposes
      .filter((purpose) => purpose.owner === "organisation")
      .map((purpose) => purpose.id),
  );
  const forOrganisation = (await ce.pendingPrompts(session.org, VARIANT)).filter(
    (prompt) =>
      prompt.kind === "acceptance" &&
      prompt.purposes.some((purpose) => organisationPurposes.has(purpose)),
  );
  return [...own, ...forOrganisation];
}

app.post("/sign-in", async (c) => {
  const session = await signIn(c.env.DB, await body(c, SignInSchema));
  // Local state only: sign-in works whether or not core can be reached.
  return c.json({
    token: session.token,
    person: session.person,
    org: session.org ?? null,
    prompts: await prompts(c, session),
  });
});

// Everything below needs a session.
app.use("*", async (c, next) => {
  const session = await sessionOf(c.env.DB, c.req.raw);
  if (!session) return fail("unauthorized");
  c.set("session", session);
  await next();
  return undefined;
});

app.get("/prompts", async (c) => c.json({ prompts: await prompts(c, c.var.session) }));

// The answer to a `consent` prompt, and the switch in the shop's own settings.
app.post("/prompts/consent", async (c) => {
  const input = await body(
    c,
    v.strictObject({
      purpose: v.string(),
      granted: v.boolean(),
      policy: v.exactOptional(v.string()),
    }),
  );
  const ce = consent(c.env);
  const record = {
    subject: c.var.session.person,
    purpose: input.purpose,
    context: VARIANT,
  };
  // Recorded in the shop's database and effective at once; core gets the event in the
  // background. A withdrawal also runs the purpose's deletion callback before it returns.
  const event = input.granted ? await ce.grant(record) : await ce.withdraw(record);
  return c.json({ event: event.id, type: event.type }, 201);
});

// The answer to an `acceptance` prompt. For the company, only its administrator may answer.
app.post("/prompts/accept", async (c) => {
  const input = await body(
    c,
    v.strictObject({
      document: v.string(),
      for: v.exactOptional(v.picklist(["me", "organisation"])),
    }),
  );
  const { session } = c.var;
  const ce = consent(c.env);
  if (input.for !== "organisation") {
    const event = await ce.accept({
      subject: session.person,
      document: input.document,
      context: VARIANT,
    });
    return c.json({ event: event.id, subject: event.subject }, 201);
  }
  if (session.org === undefined || !session.orgAdmin) {
    return fail("forbidden", "Only an administrator of the company accepts documents for it.");
  }
  // The company is the subject; the person who clicked is the actor, with the authority the
  // shop vouches for.
  const event = await ce.accept({
    subject: session.org,
    actor: session.person,
    authority: ["terms.accept"],
    document: input.document,
    context: VARIANT,
  });
  return c.json({ event: event.id, subject: event.subject }, 201);
});

// `announcement` prompts that were shown, and `notice` prompts that were shown.
app.post("/prompts/seen", async (c) => {
  const input = await body(
    c,
    v.strictObject({
      purposes: v.exactOptional(v.array(v.string())),
      documents: v.exactOptional(v.array(v.string())),
    }),
  );
  const ce = consent(c.env);
  const { person } = c.var.session;
  await ce.markAnnounced(person, input.purposes ?? []);
  for (const document of input.documents ?? []) {
    await ce.noticeShown({ subject: person, document, context: VARIANT });
  }
  return c.body(null, 204);
});

// The link into core's user dashboard (the privacy centre): choices, documents, export, erasure.
// The identity token in its fragment is valid for five minutes and can be used once.
app.get("/privacy-centre", async (c) => {
  const { session } = c.var;
  const url = await consent(c.env).dashboardUrl({
    actor: session.person,
    // What the shop vouches for. Accepting documents is asserted only where it is true for
    // everything the token covers: a member who does not administer the company's account
    // accepts their own terms in the shop, not in the privacy centre.
    authority: [
      "consent.manage",
      "privacy.manage",
      "data.request",
      ...(session.org === undefined || session.orgAdmin ? (["terms.accept"] as const) : []),
    ],
    ...(session.org === undefined ? {} : { org: session.org }),
  });
  return c.json({ url });
});

// What the shop itself holds about the customer, and what is switched on for them.
app.get("/my-data", async (c) => {
  const { session } = c.var;
  const ce = consent(c.env);
  await ensureSchema(c.env.DB);
  return c.json({
    stores: await personData(c.env.DB, session.person),
    decisions: await ce.decisions(session.person),
    features: {
      newsletter: await ce.featureEntitled(session.person, "newsletter"),
      "team-notes":
        session.org !== undefined &&
        (await ce.featureEntitled(session.person, "team-notes", { org: session.org })),
    },
  });
});

// ---------------------------------------------------------------------------------------------
// 3. The shop's features. Each asks the SDK before it runs and before it stores.
// ---------------------------------------------------------------------------------------------

// Guard by declaration: `routes` in privacy/purposes/*.yaml say which purpose a path serves. The
// middleware lets a request through only if every such purpose is on for the signed-in person.
const byDeclaredRoutes = (c: Ctx, next: () => Promise<void>) =>
  consent(c.env).middleware({ subject: (ctx) => (ctx as Ctx).var.session.person })(c, next);
app.use("/account", byDeclaredRoutes);
app.use("/account/*", byDeclaredRoutes);
app.use("/newsletter", byDeclaredRoutes);
app.use("/page-views", byDeclaredRoutes);

// The account: the required purpose, permitted by the contract. It is on once the customer has
// accepted the terms.
app.get("/account", async (c) => {
  await ensureSchema(c.env.DB);
  return c.json({ account: (await personData(c.env.DB, c.var.session.person))["d1:accounts"] });
});

app.put("/account", async (c) => {
  const { person } = c.var.session;
  const ce = consent(c.env);
  await ensureSchema(c.env.DB);
  // Collection check: only the fields this route is declared to collect are kept.
  const input = await ce.filterInput("/account", await c.req.json().catch(() => ({})), {
    fields: { name: "account.name", email: "contact.email" },
    subject: person,
  });
  const account = v.safeParse(
    v.object({ name: v.pipe(v.string(), v.minLength(1)), email: v.pipe(v.string(), v.email()) }),
    input.value,
  );
  if (!account.success) return fail("invalid_request");
  // Storage check: the write names the declared data items it stores, and is refused if their
  // purposes are off for the customer.
  await ce
    .store("d1:accounts")
    .write({ subject: person, items: ["account.name", "contact.email"] }, (db) =>
      db
        .prepare(
          `INSERT INTO accounts (user_id, name, email, updated_at) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT (user_id) DO UPDATE SET name = ?2, email = ?3, updated_at = ?4`,
        )
        .bind(person, account.output.name, account.output.email, new Date().toISOString()),
    );
  return c.json({ account: account.output, dropped: input.dropped });
});

// The newsletter: the optional feature. It needs the customer's consent.
app.get("/newsletter", async (c) => {
  await ensureSchema(c.env.DB);
  return c.json({
    newsletter: (await personData(c.env.DB, c.var.session.person))["d1:newsletter"],
  });
});

app.put("/newsletter", async (c) => {
  const { person } = c.var.session;
  const input = await body(
    c,
    v.strictObject({
      topics: v.pipe(v.array(v.pipe(v.string(), v.maxLength(40))), v.maxLength(20)),
    }),
  );
  await ensureSchema(c.env.DB);
  await consent(c.env)
    .store("d1:newsletter")
    .write({ subject: person, items: ["newsletter.topics"] }, (db) =>
      db
        .prepare(
          `INSERT INTO newsletter (user_id, topics, updated_at) VALUES (?1, ?2, ?3)
           ON CONFLICT (user_id) DO UPDATE SET topics = ?2, updated_at = ?3`,
        )
        .bind(person, JSON.stringify(input.topics), new Date().toISOString()),
    );
  return c.json({ newsletter: { topics: input.topics } });
});

// Usage statistics: runs on a legitimate interest until the customer objects.
app.post("/page-views", async (c) => {
  const { person } = c.var.session;
  const input = await body(c, v.strictObject({ path: v.pipe(v.string(), v.maxLength(200)) }));
  await ensureSchema(c.env.DB);
  await consent(c.env)
    .store("d1:page_views")
    .write({ subject: person, items: ["usage.page_views"] }, (db) =>
      db
        .prepare("INSERT INTO page_views (user_id, path, viewed_at) VALUES (?, ?, ?)")
        .bind(person, input.path, new Date().toISOString()),
    );
  return c.body(null, 204);
});

// Team notes: the company's data. On once the company has accepted the terms of data use; the
// check names the company the person acts within.
app.use("/team/notes", async (c, next) => {
  const { session } = c.var;
  if (session.org === undefined) return fail("forbidden", "Sign in for a company to use notes.");
  const refusal = await consent(c.env).guard(
    session.person,
    { feature: "team-notes" },
    { org: session.org },
  );
  if (refusal) return refusal;
  await next();
  return undefined;
});

app.get("/team/notes", async (c) => {
  await ensureSchema(c.env.DB);
  return c.json({ notes: await teamNotes(c.env.DB, c.var.session.org ?? "") });
});

app.post("/team/notes", async (c) => {
  const { session } = c.var;
  const org = session.org ?? "";
  const input = await body(
    c,
    v.strictObject({ note: v.pipe(v.string(), v.minLength(1), v.maxLength(500)) }),
  );
  await ensureSchema(c.env.DB);
  // The stored record is about the company, so the company is the subject of the check.
  await consent(c.env)
    .store("d1:team_notes")
    .write({ subject: org, items: ["team.notes"] }, (db) =>
      db
        .prepare("INSERT INTO team_notes (org_id, author, note, written_at) VALUES (?, ?, ?, ?)")
        .bind(org, session.person, input.note, new Date().toISOString()),
    );
  return c.body(null, 201);
});

app.notFound(() => fail("not_found"));

export { PURPOSE };

export default {
  fetch: app.fetch,
  // -------------------------------------------------------------------------------------------
  // 4. Background work, every few minutes: send recorded events to core, sync with it, run the
  //    deletions that withdrawals and objections call for, fulfil export and erasure requests,
  //    sweep data past its retention. Nothing here is needed to answer a request, and all of it
  //    waits patiently while core is away.
  // -------------------------------------------------------------------------------------------
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      (async () => {
        await consent(env).scheduled();
        await ensureSchema(env.DB);
        await env.DB.prepare("DELETE FROM exports WHERE expires_at < ?")
          .bind(new Date().toISOString())
          .run();
        await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?")
          .bind(new Date().toISOString())
          .run();
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
