/**
 * The shop's declaration code: every function that works with personal data is tied to a
 * declaration of PRIVACY.md with `declaration("<id>")`. The SDK runs such code only for a party
 * that is entitled to the declaration, and labels what it returns.
 *
 * Both forms are shown: the wrapper of a plain function, and the decorator on a class method.
 */
import * as v from "valibot";
import {
  declaration,
  identify,
  label,
  open,
  outbound,
  userConsentToFeature,
  type Features,
  type Labelled,
  type SessionIdentity,
  type StepResult,
} from "@consentedge/sdk";

/** What the shop sells. Public, and not personal data. */
export const PRODUCTS = [
  { path: "/products/tea", name: "Green tea" },
  { path: "/products/teapot", name: "Teapot" },
  { path: "/products/cups", name: "Two cups" },
] as const;

/**
 * The shop's features and the declarations each needs. The home page asks the SDK about them to
 * leave a feature out up front.
 */
export const features = {
  themes: ["preferences"],
  statistics: ["analytics"],
  suggestions: ["analytics", "recommendations"],
  loyalty: ["loyalty"],
  team: ["team"],
} as const satisfies Features;

declare module "@consentedge/sdk" {
  interface Register {
    features: typeof features;
  }
}

/** A customer number or an organisation's number: the shop's opaque IDs. */
const OpaqueId = v.pipe(v.string(), v.regex(/^[a-z0-9][a-z0-9-]{0,62}$/));

/** The sign-in form. An empty organisation means: for myself. */
export const SignInSchema = v.object({
  user: OpaqueId,
  organisation: v.optional(v.union([OpaqueId, v.literal("")])),
  representative: v.optional(v.string()),
});
type SignIn = v.InferOutput<typeof SignInSchema>;

/** Who a sign-in form names, as the SDK's session. */
function identityOf(form: SignIn): SessionIdentity {
  if (!form.organisation) return { user: form.user };
  return {
    user: form.user,
    organisation: form.organisation,
    // Only an authorised representative consents for the organisation.
    authority: form.representative === undefined ? [] : ["consent.manage"],
  };
}

/** Wrapper form. The row of the `sessions` table for a sign-in. */
export const newSession = declaration("account")((form: SignIn, token: string) => {
  const who = identityOf(form);
  return {
    token,
    user_id: who.user,
    organisation: who.organisation ?? null,
    representative: who.authority?.length ? 1 : 0,
    created_at: Date.now(),
  };
});

/** Wrapper form. Tells the SDK who is signed in from now on; it tells the middleware. */
export const announce = declaration("account")((form: SignIn) => {
  identify(identityOf(form));
  return true;
});

/** A page view as the statistics script reports it. */
export const ViewSchema = v.object({
  path: v.pipe(v.string(), v.regex(/^\/[A-Za-z0-9/_-]{0,200}$/)),
});
type View = v.InferOutput<typeof ViewSchema>;

/** Wrapper form. Counts a page view of a browser. */
export const countView = declaration("analytics")((view: View, browser: string | null) => ({
  path: view.path,
  known: browser !== null,
}));

/** Decorator form. Suggests products from the page a visitor opened. */
export class Recommender {
  @declaration("recommendations")
  async suggest(
    seen: Labelled<string | null, "analytics">,
  ): StepResult<string[], "analytics" | "recommendations"> {
    const path = open(seen);
    return label(PRODUCTS.filter((product) => product.path !== path).map(({ name }) => name));
  }
}

/** Where the shop tells its mailer and the parcel service about a customer. */
const RECIPIENTS = [
  "https://mail.example.net/lists/order-updates",
  "https://parcels.example.net/profiles",
];

/**
 * Wrapper form. Tells the mailer and the parcel service whose orders to send updates about. The
 * SDK keeps a holding for each of the two hosts. The reference is the customer number: it is
 * what the recipient knows the record by, and what a deletion task names.
 */
export const sendUpdates = declaration("order-updates")(async (customer: string) => {
  const answers: boolean[] = [];
  for (const url of RECIPIENTS) {
    const response = await outbound(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ customer }),
      },
      { ref: customer },
    );
    answers.push(response.ok);
  }
  return { updates: answers.every(Boolean) };
});

/**
 * Wrapper form. The consent state of another customer, named by the shop's opaque ID: which
 * features the shop may use for them. It is answered from the app's own copy of the records.
 */
export const featuresOfUser = declaration("account")(async (user: string) => {
  const answers = await Promise.all(
    (Object.keys(features) as (keyof typeof features)[]).map((feature) =>
      userConsentToFeature(user, feature),
    ),
  );
  return Object.fromEntries(answers.map((answer) => [answer.feature, answer.entitled]));
});
