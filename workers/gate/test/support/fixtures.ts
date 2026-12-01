/** The policy and the route map the tests of the middleware share. */
import { routeMap, type DataGraph, type RouteMap } from "@consentedge/schema";

/** The app slug of the tests. */
export const APP = "example";

/** A `PRIVACY.md` with required and optional declarations of every kind the tests need. */
export const PRIVACY_MD = `<!-- consentedge:policy
app: example
locale: en
category: performance = measurement "Performance"
-->

# Privacy policy

Example Ltd runs this site. Questions go to {{contact.name}}.

<!-- consentedge:declaration
id: account
optional: false
owner: person
data: account.email = collect, store, use
cookies: session, theme
storage: ui.*
scripts: /app.js
-->

## Your account

We keep your email address to sign you in.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: performance-tracking
revision: 2
optional: true
owner: person
category: performance
data: usage.page_views = collect, use
hosts: *.analytics.example
scripts: cdn.analytics.example/tag/*.js
cookies: _perf_*
storage: perf.*
deletion: host *.analytics.example = user "Sign in at the analytics provider and delete your profile." https://privacy.analytics.example/delete
deletion: store legacy-stats = manual "Ask operations to purge the archive row."
-->

## Performance measurement

We measure which pages are used.

{{#if jurisdiction US-CA}}
California residents can also opt out of the sale of this data.
{{/if}}

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: heatmaps
optional: true
owner: person
category: performance
depends-on: performance-tracking
cookies: _heat
-->

## Heatmaps

We record where pages are clicked. This needs performance measurement.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: newsletter
optional: true
owner: person
category: functionality
data: contact.email = store, use
cookies: nl_*
-->

## Newsletter

We send you our newsletter.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: local-offers
optional: true
owner: person
category: marketing
jurisdiction: US-CA
cookies: offers
-->

## Local offers

We show offers of shops near you.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: team-reports
optional: true
owner: organisation
category: functionality
cookies: team
-->

## Team reports

We make reports about your organisation's use of the site.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: portal-terms
optional: false
owner: person
data: account.orders = use
cookies: portal_session
zones: /portal/*
-->

## Customer portal

In the customer portal we show what your account holds. This is required to use the portal.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: portal-insights
optional: true
owner: person
category: functionality
data: usage.portal = collect, use
hosts: insights.example
scripts: /portal-insights.js
cookies: _portal_*
storage: portal.*
zones: /portal/*
-->

## Portal insights

We remember how you use the customer portal to arrange it for you.

<!-- /consentedge:declaration -->

## Contact

Write to {{contact.name}} with any question.
`;

/** The values the test policy is approved with. */
export const VARIABLES = { "contact.name": "Jo Privacy" };

/** The same policy with one more optional declaration: a new version. */
export const PRIVACY_MD_V2 = PRIVACY_MD.replace(
  "## Contact",
  `<!-- consentedge:declaration
id: surveys
optional: true
owner: person
category: functionality
cookies: survey
-->

## Surveys

We ask you what you think.

<!-- /consentedge:declaration -->

## Contact`,
);

const entry = (kind: "api" | "page", method: string, path: string, inputs: string[]) => ({
  kind,
  method,
  path,
  inputs,
  runs: [],
});

const GRAPH = {
  v: 0,
  app: APP,
  nodes: [
    "account",
    "performance-tracking",
    "newsletter",
    "local-offers",
    "team-reports",
    "portal-terms",
    "portal-insights",
    "beta",
  ].map((id) => ({ kind: "input", id: `in:${id}`, labels: [id], source: "body", sdk: true })),
  edges: [],
  entries: [
    entry("page", "GET", "/", []),
    entry("page", "GET", "/stats", ["in:performance-tracking"]),
    entry("api", "GET", "/api/stats", ["in:performance-tracking"]),
    entry("api", "GET", "/api/items/:id", ["in:account"]),
    entry("api", "POST", "/api/newsletter", ["in:newsletter"]),
    entry("page", "GET", "/offers", ["in:local-offers"]),
    entry("api", "GET", "/api/offers", ["in:local-offers"]),
    entry("page", "GET", "/team", ["in:team-reports"]),
    entry("api", "GET", "/api/team", ["in:team-reports"]),
    entry("page", "GET", "/portal", ["in:portal-terms"]),
    entry("page", "GET", "/portal/orders", ["in:portal-terms", "in:portal-insights"]),
    entry("api", "GET", "/portal/api/orders", ["in:portal-terms"]),
    entry("api", "GET", "/portal/api/insights", ["in:portal-insights"]),
    // A route outside the zone that reaches a declaration of the zone: a fault of the app.
    entry("api", "GET", "/api/insights", ["in:portal-insights"]),
    entry("page", "GET", "/beta", ["in:beta"]),
    entry("api", "GET", "/api/beta", ["in:beta"]),
  ],
} as unknown as DataGraph;

/** The route map of the test app. `/beta` reaches a declaration the policy does not have. */
export function testRouteMap(): Promise<RouteMap> {
  return routeMap(GRAPH);
}
