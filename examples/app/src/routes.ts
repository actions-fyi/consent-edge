/**
 * The shop's routes. Every input is read through the SDK and labelled with a declaration; every
 * answer with labelled data leaves through `respond`. The handlers do not check consent for the
 * route: the middleware does that before it forwards a request.
 */
import { problem, PROBLEM_CONTENT_TYPE } from "@consentedge/schema";
import {
  combine,
  consentToFeature,
  declaration,
  field,
  identify,
  isRefused,
  open,
  portalUrl,
  readBody,
  readCookie,
  readParam,
  readQuery,
  respond,
  respondRefused,
  type Labelled,
} from "@consentedge/sdk";
import { Hono } from "hono";
import * as v from "valibot";
import { STATS_SCRIPT } from "./assets.ts";
import {
  countView,
  features,
  announce,
  featuresOfUser,
  newSession,
  Recommender,
  SignInSchema,
  sendUpdates,
  ViewSchema,
} from "./features.ts";
import { accountPage, homePage } from "./pages.ts";
import { sessionCookie, sessionEndCookie, signedIn, type SignedIn } from "./session.ts";
import { members, orders, pageViews, sessions, wishlist } from "./stores.ts";

export const app = new Hono();

// Hono answers 500 for anything a handler throws. The SDK turns an input that does not fit its
// schema into a 400 problem, so errors are passed on to it.
app.onError((error) => {
  throw error;
});

const recommender = new Recommender();

/** Wrapper form. The account page with the customer's orders, built inside the code of `orders`. */
const showAccount = declaration("orders")(
  (who: SignedIn, placed: Labelled<{ item: string }, "orders">[], portal: string) =>
    accountPage({ who, orders: placed.map((order) => open(order).item), portal }),
);

const ItemSchema = v.object({ item: v.pipe(v.string(), v.minLength(1), v.maxLength(100)) });

/** True when the site is served over `https:`; the session cookie is `Secure` then. */
const isSecure = (url: string): boolean => new URL(url).protocol === "https:";

function signInRequired(): Response {
  return new Response(JSON.stringify(problem("unauthorized", { detail: "Sign in first." })), {
    status: 401,
    headers: { "content-type": PROBLEM_CONTENT_TYPE },
  });
}

function seeOther(location: string, cookie: string): Response {
  return new Response(null, { status: 303, headers: { location, "set-cookie": cookie } });
}

/** Which of the shop's features may run for the party of the request. */
async function entitledFeatures(): Promise<Record<string, boolean>> {
  const answers = await Promise.all(
    (Object.keys(features) as (keyof typeof features)[]).map((name) => consentToFeature(name)),
  );
  return Object.fromEntries(answers.map((answer) => [answer.feature, answer.entitled]));
}

// The home page. It shows who is signed in, which is data of the required declaration
// `account`, and nothing that needs consent.
app.get("/", async (c) => {
  // Not declared in PRIVACY.md: the middleware strips this cookie and reports it.
  c.header("set-cookie", "legacy_tracker=1; Path=/; Max-Age=3600; SameSite=Lax");
  return c.html(homePage({ who: signedIn(), features: await entitledFeatures() }));
});

// The statistics script: a file, not a data path.
app.get("/assets/stats.js", (c) =>
  c.body(STATS_SCRIPT, 200, { "content-type": "text/javascript; charset=utf-8" }),
);

// Sign-in. The session is the shop's own; the SDK tells the middleware who it is for.
app.post("/session", async (c) => {
  const form = await readBody("account", SignInSchema);
  const token = crypto.randomUUID();
  const session = await newSession(form, token);
  if (isRefused(session)) return respondRefused(session);
  // Written for the party that asked: the visitor the middleware let through.
  const written = await sessions.insert({
    token: field(session, "token"),
    user_id: field(session, "user_id"),
    organisation: field(session, "organisation"),
    representative: field(session, "representative"),
    created_at: field(session, "created_at"),
  });
  if (isRefused(written)) return respondRefused(written);
  // From here on the request is the customer's, and the middleware is told so.
  const announced = await announce(form);
  if (isRefused(announced)) return respondRefused(announced);
  return seeOther("/", sessionCookie(token, isSecure(c.req.url)));
});

// Sign-out, on every device.
app.post("/session/end", async (c) => {
  const who = signedIn();
  if (who) await sessions.delete({ user_id: who.user });
  identify(null);
  return seeOther("/", sessionEndCookie(isSecure(c.req.url)));
});

// Who is signed in, and which features may run. The customer number is data of `account` (the
// `identity` option). That declaration is required, so no consent is needed.
app.get("/api/me", async () => {
  const who = signedIn();
  return respond({
    user: who?.user ?? null,
    organisation: who?.organisation ?? null,
    features: await entitledFeatures(),
  });
});

// The theme the browser keeps in its cookie.
app.get("/api/preferences", () => {
  const theme = readCookie("preferences", "theme");
  return respond(combine({ theme }));
});

// A page view, reported by the statistics script. Kept for signed-in customers.
app.post("/api/views", async () => {
  const view = await readBody("analytics", ViewSchema);
  const browser = readCookie("analytics", "_stats_id");
  const counted = await countView(view, browser);
  if (isRefused(counted)) return respondRefused(counted);
  const who = signedIn();
  if (who && who.organisation === null) {
    const written = await pageViews.insert({
      user_id: who.user,
      path: field(counted, "path"),
      seen_at: Date.now(),
    });
    if (isRefused(written)) return respondRefused(written);
  }
  return respond(counted);
});

// Suggestions from the page the visitor opened.
app.get("/api/recommendations", async () => {
  const seen = readQuery("analytics", "seen");
  const picks = await recommender.suggest(seen);
  if (isRefused(picks)) return respondRefused(picks);
  return respond(picks);
});

// Joining the loyalty programme. The handler reads no input, but it writes under `loyalty`.
app.post("/api/loyalty", async () => {
  const who = signedIn();
  if (!who) return signInRequired();
  const written = await members.insert({ user_id: who.user, since: Date.now() }, { replace: true });
  if (isRefused(written)) return respondRefused(written);
  return respond({ member: true });
});

// The wish list of the organisation the customer acts for.
app.post("/api/team/wishlist", async () => {
  const body = await readBody("team", ItemSchema);
  const who = signedIn();
  if (!who?.organisation) return signInRequired();
  const written = await wishlist.insert({ org_id: who.organisation, item: field(body, "item") });
  if (isRefused(written)) return respondRefused(written);
  return respond({ added: true });
});

app.get("/api/team/wishlist", async () => {
  const who = signedIn();
  if (!who?.organisation) return signInRequired();
  return respond(combine(await wishlist.select(["item"], { org_id: who.organisation })));
});

// The account area: a zone of the site. `orders` is required for using it and `order-updates`
// is optional; both are active under /account only (`zones` in PRIVACY.md). The middleware asks
// for them when the party enters the zone, not on the rest of the shop.
app.get("/account", async (c) => {
  const who = signedIn();
  if (!who) return c.html(accountPage({ who: null, orders: [], portal: null }));
  const placed = await orders.select(["item"], { user_id: who.user }, { orderBy: "placed_at" });
  // The link opens core's privacy portal for this customer, without a second sign-in.
  const page = await showAccount(who, placed, await portalUrl());
  if (isRefused(page)) return respondRefused(page);
  return respond(page, { headers: { "content-type": "text/html; charset=utf-8" } });
});

app.get("/account/api/orders", async () => {
  const who = signedIn();
  if (!who) return signInRequired();
  return respond(combine(await orders.select(["item"], { user_id: who.user })));
});

app.post("/account/api/orders", async () => {
  const body = await readBody("orders", ItemSchema);
  const who = signedIn();
  if (!who) return signInRequired();
  const written = await orders.insert({
    user_id: who.user,
    item: field(body, "item"),
    placed_at: Date.now(),
  });
  if (isRefused(written)) return respondRefused(written);
  return respond({ ordered: true });
});

// Order updates: the customer number goes to the mailer and the parcel service.
app.post("/account/api/updates", async () => {
  const who = signedIn();
  if (!who) return signInRequired();
  const sent = await sendUpdates(who.user);
  if (isRefused(sent)) return respondRefused(sent);
  return respond(sent);
});

// The consent state of a customer, named by the shop's opaque ID. For the shop's back office:
// a real app puts this behind its own authorisation.
app.get("/api/users/:id/features", async (c) => {
  const id = readParam("account", "id", c.req.param("id"));
  const answers = await featuresOfUser(id);
  if (isRefused(answers)) return respondRefused(answers);
  return respond(answers);
});
