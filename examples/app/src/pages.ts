/**
 * The shop's pages, as HTML. The home page holds who is signed in: the customer number of the
 * session, which is data of the declaration `account`. The account page also lists the
 * customer's orders, data of `orders`.
 */
import { SUGGESTIONS_SCRIPT, THEME_SCRIPT } from "./assets.ts";
import { PRODUCTS } from "./features.ts";
import type { SignedIn } from "./session.ts";

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);
}

const STYLE = `
body { font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; }
html[data-theme="dark"] body { background: #16181d; color: #e8eaed; }
label { display: block; margin: 0.5rem 0; }
li[data-entitled="false"] { opacity: 0.6; }
`;

/** What the home page shows. */
export interface Home {
  who: SignedIn | null;
  /** Each feature of the shop and whether it may run for this party. */
  features: Record<string, boolean>;
}

function account(who: SignedIn | null): string {
  if (who) {
    const organisation = who.organisation === null ? "" : ` for <b>${escape(who.organisation)}</b>`;
    return `<p id="who">Signed in as <b>${escape(who.user)}</b>${organisation}.</p>
<p><a href="/account">Your account</a></p>
<form method="post" action="/session/end"><button>Sign out</button></form>`;
  }
  return `<p id="who">Not signed in.</p>
<form method="post" action="/session">
  <label>Customer number <input name="user" required pattern="[a-z0-9][a-z0-9-]*"></label>
  <label>Organisation (optional) <input name="organisation" pattern="[a-z0-9][a-z0-9-]*"></label>
  <label><input type="checkbox" name="representative" value="yes"> I may decide for the organisation</label>
  <button>Sign in</button>
</form>`;
}

/** What the account page shows. */
export interface Account {
  who: SignedIn | null;
  /** The items the customer ordered: data of the declaration `orders`. */
  orders: readonly string[];
  /** The URL that opens the privacy portal for the customer (`portalUrl()`); `null` for nobody. */
  portal: string | null;
}

/**
 * The page of the account area, a zone of the site. It has no script: the orders are placed
 * and the order updates switched on through the API under `/account/api`.
 */
export function accountPage({ who, orders, portal }: Account): string {
  const body = who
    ? `<p id="who">Account of <b>${escape(who.user)}</b>.</p>
<h2>Your orders</h2>
<ul id="orders">
${orders.map((item) => `<li>${escape(item)}</li>`).join("\n")}
</ul>
${portal === null ? "" : `<p><a id="portal" href="${escape(portal)}" rel="noopener">Your privacy choices and requests</a></p>`}`
    : `<p id="who">Not signed in. Sign in on the <a href="/">home page</a> to see your orders.</p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Your account</title>
<style>${STYLE}</style>
</head>
<body>
<h1>Your account</h1>
${body}
<p><a href="/">Back to the shop</a></p>
</body>
</html>`;
}

/**
 * The home page. The script tags are there for every party: the middleware removes the ones the
 * party did not consent to. The list of suggestions is left out up front instead, to show the
 * consent query.
 */
export function homePage({ who, features }: Home): string {
  const featureList = Object.entries(features)
    .map(
      ([name, entitled]) =>
        `<li data-feature="${escape(name)}" data-entitled="${entitled}">${escape(name)}: ${entitled ? "on" : "off"}</li>`,
    )
    .join("\n");
  const suggestions = features["suggestions"]
    ? `<h2>Suggested for you</h2>
<ul id="suggestions"></ul>
<script data-consentedge-declaration="recommendations">${SUGGESTIONS_SCRIPT}</script>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Example shop</title>
<style>${STYLE}</style>
</head>
<body>
<h1>Example shop</h1>
${account(who)}
<h2>Products</h2>
<ul id="products">
${PRODUCTS.map((product) => `<li>${escape(product.name)}</li>`).join("\n")}
</ul>
${suggestions}
<h2>Features</h2>
<ul id="features">
${featureList}
</ul>
<button id="theme" type="button">Switch theme</button>
<script data-consentedge-declaration="preferences">${THEME_SCRIPT}</script>
<script src="/assets/stats.js"></script>
<!-- Not declared in PRIVACY.md: the middleware removes it and reports it. -->
<script src="https://cdn.undeclared.example/widget.js"></script>
</body>
</html>`;
}
