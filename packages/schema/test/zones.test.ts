import { describe, expect, test } from "vitest";
import {
  activeDeclarations,
  compareDeclarations,
  cookieDecision,
  decideAll,
  DriftReportSchema,
  entitled,
  entitledAnywhere,
  entitledDeclarations,
  expiryScope,
  FindingSchema,
  formatPrivacyMd,
  hostDecision,
  isActiveAt,
  isZonePattern,
  matchesZonePattern,
  parsePrivacyMd,
  promptDecision,
  renderPolicy,
  routeAction,
  routeMap,
  routeWithinZones,
  routeZoneIssues,
  scriptDecision,
  storageDecision,
  validateGraph,
  zonePath,
  zonePatternProblem,
  zonesWithin,
  type ConsentState,
  type DataGraph,
  type EntitlementContext,
} from "../src/index.ts";
import * as v from "valibot";
import { at, DE, examplePolicy, policyOf, snapshots } from "./fixtures.ts";

const POLICY = policyOf([
  "id: account\noptional: false\nowner: person\ncookies: session",
  "id: ads\noptional: true\nowner: person\ncategory: marketing\ncookies: _ads",
  "id: portal-terms\noptional: false\nowner: person\nzones: /portal/*\ncookies: portal_session",
  [
    "id: portal-chat",
    "optional: true",
    "owner: person",
    "category: functionality",
    "depends-on: portal-terms",
    "zones: /portal/chat/*",
    "cookies: chat_*",
    "storage: chat.*",
    "hosts: chat.example",
    "scripts: chat.example/widget.js",
  ].join("\n"),
]);

describe("zone patterns (§3)", () => {
  test("a zone pattern is a name pattern for a normalised path", () => {
    for (const pattern of ["/", "/portal", "/portal/*", "/*", "/a/*/b", "/files/*.pdf", "/a%20b"]) {
      expect(zonePatternProblem(pattern), pattern).toBeNull();
      expect(isZonePattern(pattern)).toBe(true);
    }
    for (const pattern of ["", "portal", "*", "/a b", "/a,b", "/a?x=1", "/a#b", "/a**", "/ä"]) {
      expect(isZonePattern(pattern), pattern).toBe(false);
    }
    expect(isZonePattern(`/${"a".repeat(128)}`)).toBe(false);
    expect(isZonePattern(7)).toBe(false);
  });

  test("the whole path must match; * also matches /", () => {
    expect(matchesZonePattern("/portal", "/portal")).toBe(true);
    expect(matchesZonePattern("/portal", "/portal/x")).toBe(false);
    expect(matchesZonePattern("/portal", "/portals")).toBe(false);
    expect(matchesZonePattern("/portal*", "/portals/x")).toBe(true);
    expect(matchesZonePattern("/files/*.pdf", "/files/a/b.pdf")).toBe(true);
    expect(matchesZonePattern("/files/*.pdf", "/files/a/b.txt")).toBe(false);
    expect(matchesZonePattern("/*", "/")).toBe(true);
    expect(matchesZonePattern("/", "/x")).toBe(false);
    expect(() => matchesZonePattern("portal", "/portal")).toThrow(TypeError);
  });

  test("a pattern that ends with /* also covers the path before it, as a route pattern does", () => {
    expect(matchesZonePattern("/portal/*", "/portal")).toBe(true);
    expect(matchesZonePattern("/portal/*", "/portal/")).toBe(true);
    expect(matchesZonePattern("/portal/*", "/portal/a/b")).toBe(true);
    expect(matchesZonePattern("/portal/*", "/portalx")).toBe(false);
    expect(matchesZonePattern("/portal/*", "/")).toBe(false);
  });

  test("the path is matched in its one spelling, without query and one final /", () => {
    expect(zonePath("/portal/?x=1#y")).toBe("/portal");
    expect(zonePath("/")).toBe("/");
    expect(zonePath("/a%2Fb/%70ortal")).toBe("/a%2Fb/portal");
    expect(zonePath("/%zz")).toBeUndefined();
    expect(matchesZonePattern("/portal/*", "/%70ortal/x?y=/other")).toBe(true);
    expect(matchesZonePattern("/portal/*", "/a%2Fportal/x")).toBe(false);
    expect(() => matchesZonePattern("/a b", "/a b")).toThrow(TypeError);
    expect(matchesZonePattern("/a%20b", "/a b")).toBe(true);
    expect(matchesZonePattern("/*", "/%zz")).toBe(false);
  });

  test("without zones a declaration is active on the whole site", () => {
    expect(isActiveAt({}, "/anything")).toBe(true);
    expect(isActiveAt({ zones: [] }, "/anything")).toBe(true);
    expect(isActiveAt({ zones: ["/portal/*", "/checkout"] }, "/checkout")).toBe(true);
    expect(isActiveAt({ zones: ["/portal/*", "/checkout"] }, "/shop")).toBe(false);
    // Without a path the question is about the site as a whole.
    expect(isActiveAt({ zones: ["/portal/*"] }, undefined)).toBe(true);
  });
});

describe("zones in PRIVACY.md (§3)", () => {
  test("zones are a list attribute: parsed, sorted, written back", () => {
    const source = policyOf([
      "id: a\noptional: false\nowner: person\nzones: /portal/*, /checkout\nzones: /account",
    ]);
    const policy = examplePolicy(source);
    expect(policy.declarations[0]?.zones).toEqual(["/account", "/checkout", "/portal/*"]);
    const written = formatPrivacyMd(policy);
    expect(written).toContain("zones: /account, /checkout, /portal/*");
    expect(examplePolicy(written)).toEqual(policy);
    expect(examplePolicy().declarations.map((entry) => entry.zones)).toEqual([[], []]);
  });

  test("a malformed or repeated zone is an error with its line", () => {
    const bad = parsePrivacyMd(policyOf(["id: a\noptional: false\nowner: person\nzones: portal"]));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues.map((issue) => issue.code)).toEqual(["invalid_value"]);
    const twice = parsePrivacyMd(
      policyOf(["id: a\noptional: false\nowner: person\nzones: /a\nzones: /a"]),
    );
    if (!twice.ok) expect(twice.issues.map((issue) => issue.code)).toEqual(["duplicate_attribute"]);
    expect(twice.ok).toBe(false);
  });

  test("a declaration is active only where the declarations it depends on are", () => {
    const fine = parsePrivacyMd(POLICY);
    expect(fine.ok).toBe(true);
    for (const [zones, dependencyZones] of [
      ["", "zones: /portal/*"],
      ["zones: /portal/*, /shop", "zones: /portal/*"],
      ["zones: /port*", "zones: /portal/*"],
    ]) {
      const result = parsePrivacyMd(
        policyOf([
          `id: base\noptional: false\nowner: person\n${dependencyZones}`,
          `id: top\noptional: false\nowner: person\ndepends-on: base\n${zones}`,
        ]),
      );
      expect(result.ok, zones).toBe(false);
      if (!result.ok) expect(result.issues.map((issue) => issue.code)).toEqual(["dependency_zone"]);
    }
  });

  test("inclusion of zones is exact", () => {
    expect(zonesWithin([], [])).toBe(true);
    expect(zonesWithin(["/a"], [])).toBe(true);
    expect(zonesWithin([], ["/a"])).toBe(false);
    expect(zonesWithin(["/portal/chat/*"], ["/portal/*"])).toBe(true);
    expect(zonesWithin(["/portal/*"], ["/portal/chat/*"])).toBe(false);
    expect(zonesWithin(["/portal"], ["/portal/*"])).toBe(true);
    expect(zonesWithin(["/a/*.pdf"], ["/a/*"])).toBe(true);
    expect(zonesWithin(["/a/*"], ["/a/*.pdf"])).toBe(false);
    expect(zonesWithin(["/a*"], ["/a/*", "/a"])).toBe(false);
    // The zones on the right are taken together.
    expect(zonesWithin(["/a/x", "/b/*"], ["/a/*", "/b/*"])).toBe(true);
    expect(zonesWithin(["/*"], ["/a*", "/b*"])).toBe(false);
    expect(() => zonesWithin(["a"], ["/a"])).toThrow(TypeError);
  });
});

describe("comparing zones (§5)", () => {
  const compare = async (before: string, after: string, optional: boolean) =>
    compareDeclarations(
      await snapshots(
        policyOf([`id: a\noptional: ${optional}\nowner: person\ncategory: marketing\n${before}`]),
      ),
      await snapshots(
        policyOf([`id: a\noptional: ${optional}\nowner: person\ncategory: marketing\n${after}`]),
      ),
    );

  test("wider zones widen the declaration: breaking when optional, additive when required", async () => {
    for (const [before, after] of [
      ["zones: /portal/*", "zones: /portal/*, /shop"],
      ["zones: /portal/*", ""],
      ["zones: /portal/chat/*", "zones: /portal/*"],
    ]) {
      const optional = await compare(before ?? "", after ?? "", true);
      expect(optional.tier).toBe("breaking");
      expect(optional.reasons.map((reason) => reason.code)).toEqual(["zone_widened"]);
      expect(optional.errors.map((error) => error.code)).toEqual(["breaking_without_revision"]);
      expect((await compare(before ?? "", after ?? "", false)).tier).toBe("additive");
    }
  });

  test("narrower zones are editorial, and so is another spelling of the same zones", async () => {
    const narrowed = await compare("", "zones: /portal/*", true);
    expect(narrowed.tier).toBe("editorial");
    expect(narrowed.reasons.map((reason) => reason.code)).toEqual(["declaration_narrowed"]);
    const same = await compare("zones: /portal/*", "zones: /portal, /portal/*", true);
    expect(same.reasons.map((reason) => reason.code)).toEqual(["declaration_detail_changed"]);
    expect((await compare("zones: /a", "zones: /a", true)).changed).toBe(false);
  });
});

describe("entitlements inside and outside zones (§8)", () => {
  const context = async (
    path: string | undefined,
    presented: string[],
    grants: Record<string, "granted" | "declined"> = {},
  ): Promise<EntitlementContext> => ({
    declarations: await snapshots(POLICY),
    party: {
      kind: "person",
      presented,
      grants: Object.fromEntries(
        Object.entries(grants).map(([id, state]) => [id, { state, revision: 1 }]),
      ),
    },
    jurisdiction: DE,
    path,
  });

  test("a declaration with zones is entitled only on a path inside them", async () => {
    const granted = { "portal-chat": "granted" } as const;
    const all = ["portal-chat", "portal-terms"];
    expect(entitledDeclarations(await context("/portal/chat/1", all, granted))).toEqual([
      "account",
      "portal-chat",
      "portal-terms",
    ]);
    expect(entitledDeclarations(await context("/portal/home", all, granted))).toEqual([
      "account",
      "portal-terms",
    ]);
    expect(entitledDeclarations(await context("/shop", all, granted))).toEqual(["account"]);
    expect(
      decideAll(await context("/shop", all, granted)).map((decision) => decision.reason),
    ).toEqual(["ok", "consent_missing", "outside_zone", "outside_zone"]);
    // Without a path zones do not limit the decision.
    expect(entitledAnywhere(await context("/shop", all, granted))).toEqual([
      "account",
      "portal-chat",
      "portal-terms",
    ]);
  });

  test("a required declaration of a zone counts once it was presented", async () => {
    const decision = async (presented: string[]) =>
      entitled({ ...(await context("/portal/home", presented)), declaration: "portal-terms" });
    expect(await decision([])).toEqual({
      declaration: "portal-terms",
      entitled: false,
      reason: "not_presented",
    });
    expect((await decision(["portal-terms"])).entitled).toBe(true);
    // Nobody: nothing was presented.
    expect(
      entitled({ ...(await context("/portal", [])), party: null, declaration: "portal-terms" })
        .reason,
    ).toBe("not_presented");
    // A required declaration without zones needs nothing.
    expect(
      entitled({ ...(await context("/", [])), party: null, declaration: "account" }).entitled,
    ).toBe(true);
    // The optional one of the zone depends on it.
    expect(
      entitled({
        ...(await context("/portal/chat/1", ["portal-chat"], { "portal-chat": "granted" })),
        declaration: "portal-chat",
      }),
    ).toMatchObject({ entitled: false, reason: "dependency_not_entitled" });
  });
});

describe("the prompt per path (§8)", () => {
  const state = (
    presented: string[],
    grants: ConsentState["grants"],
    policyVersion = 3,
  ): Pick<ConsentState, "answered" | "grants" | "presented" | "policyVersion"> => ({
    answered: { version: policyVersion, at: at(0) },
    policyVersion,
    presented,
    grants,
  });
  const ask = async (path: string | undefined, party: ReturnType<typeof state> | null) =>
    promptDecision({
      declarations: await snapshots(POLICY),
      policyVersion: 3,
      kind: "person",
      jurisdiction: DE,
      state: party,
      path,
    });

  test("at entry only what is active there is asked", async () => {
    expect(await ask("/", null)).toEqual({
      needed: true,
      reason: "never_asked",
      offer: ["ads"],
      required: [],
      present: ["ads"],
      entry: [],
    });
    expect(await ask("/portal/chat/7", null)).toEqual({
      needed: true,
      reason: "never_asked",
      offer: ["ads", "portal-chat"],
      required: ["portal-terms"],
      present: ["ads", "portal-chat", "portal-terms"],
      entry: ["portal-chat", "portal-terms"],
    });
  });

  test("entering a zone asks only for what is unanswered there", async () => {
    const answered = state(["ads"], { ads: { state: "declined" } });
    expect(await ask("/shop", answered)).toMatchObject({ needed: false, reason: "answered" });
    expect(await ask("/portal/home", answered)).toEqual({
      needed: true,
      reason: "zone",
      offer: [],
      required: ["portal-terms"],
      present: ["portal-terms"],
      entry: ["portal-terms"],
    });
    expect(await ask("/portal/chat", answered)).toMatchObject({
      reason: "zone",
      offer: ["portal-chat"],
      required: ["portal-terms"],
    });
  });

  test("presented once for a version is not presented again, whichever zone", async () => {
    const all = state(["ads", "portal-chat", "portal-terms"], {
      ads: { state: "declined" },
      "portal-chat": { state: "declined" },
    });
    for (const path of ["/", "/portal", "/portal/chat/1", undefined]) {
      expect(await ask(path, all), String(path)).toMatchObject({
        needed: false,
        reason: "answered",
        present: [],
      });
    }
    // A state for another policy version says nothing about this one.
    expect(await ask("/portal", state(all.presented, all.grants, 2))).toMatchObject({
      needed: true,
      reason: "new_version",
      offer: ["ads"],
      required: ["portal-terms"],
    });
  });

  test("without a path no required declaration is presented", async () => {
    expect(await ask(undefined, null)).toMatchObject({
      offer: ["ads", "portal-chat"],
      required: [],
    });
  });
});

describe("the middleware inside a zone (§12)", () => {
  const failing = (declaration: string, reason: string) => ({
    declaration,
    entitled: false,
    reason,
  });

  test("an API request without the needed answer is refused, a page gets the consent page", () => {
    const decisions = [failing("portal-terms", "not_presented")];
    expect(routeAction("api", decisions, ["portal-terms"], ["portal-terms"])).toEqual({
      action: "refuse",
      declarations: ["portal-terms"],
    });
    expect(routeAction("page", decisions, ["portal-terms"], ["portal-terms"])).toEqual({
      action: "consent_page",
      declarations: ["portal-terms"],
    });
  });

  test("the entry of a zone interrupts a page whatever its route reaches", () => {
    expect(routeAction("page", [], ["portal-chat"], ["portal-chat"])).toEqual({
      action: "consent_page",
      declarations: ["portal-chat"],
    });
    expect(routeAction("api", [], ["portal-chat"], ["portal-chat"])).toEqual({ action: "forward" });
    // Outside zones nothing changes: a page is interrupted only for what its route needs.
    expect(routeAction("page", [], ["ads"])).toEqual({ action: "forward" });
    expect(routeAction("page", [failing("ads", "consent_missing")], ["ads"])).toEqual({
      action: "consent_page",
      declarations: ["ads"],
    });
  });

  test("a declaration that is not active on the path does not stop the request", () => {
    const decisions = [failing("portal-chat", "outside_zone")];
    expect(routeAction("api", decisions, [])).toEqual({ action: "forward" });
    expect(routeAction("page", decisions, ["portal-chat"])).toEqual({ action: "forward" });
  });

  test("cookies, storage, scripts and hosts of a zoned declaration only inside its zones", async () => {
    const declarations = await snapshots(POLICY);
    const anywhere = ["account", "portal-chat", "portal-terms"];
    const inside = anywhere;
    const outside = ["account"];
    const page = "https://www.example/";
    for (const [here, decision] of [
      [inside, "allowed"],
      [outside, "outside_zone"],
    ] as const) {
      const checks = [
        cookieDecision("chat_id", declarations, here, anywhere),
        storageDecision("chat.draft", declarations, here, anywhere),
        hostDecision("chat.example", declarations, here, anywhere),
        scriptDecision(
          { src: "https://chat.example/widget.js" },
          page,
          declarations,
          here,
          anywhere,
        ),
        scriptDecision({ declaration: "portal-chat" }, page, declarations, here, anywhere),
      ];
      for (const check of checks) {
        expect(check).toMatchObject({ decision, declaration: "portal-chat" });
      }
    }
    // Entitled nowhere: blocked, as before. Without `elsewhere` nothing is outside a zone.
    expect(cookieDecision("chat_id", declarations, outside, outside).decision).toBe("blocked");
    expect(cookieDecision("chat_id", declarations, outside).decision).toBe("blocked");
    expect(cookieDecision("session", declarations, outside, anywhere).decision).toBe("allowed");
  });

  test("leaving a zone expires nothing", async () => {
    const declarations = await snapshots(POLICY);
    const scope = expiryScope({
      declarations,
      entitled: ["account", "portal-chat", "portal-terms"],
      cookies: ["chat_id", "_ads", "session"],
      storage: ["chat.draft"],
    });
    expect(scope.cookies).toEqual(["_ads"]);
    expect(scope.storage).toEqual([]);
    expect(scope.patterns.cookies).toEqual(["_ads"]);
  });
});

describe("routes and zones (§13)", () => {
  test("a route lies inside zones when every path it matches does", () => {
    expect(routeWithinZones("/anything/:id", [])).toBe(true);
    expect(routeWithinZones("/portal", ["/portal/*"])).toBe(true);
    expect(routeWithinZones("/portal/*", ["/portal/*"])).toBe(true);
    expect(routeWithinZones("/portal/:id/edit", ["/portal/*"])).toBe(true);
    expect(routeWithinZones("/portal/:id", ["/portal/*/edit"])).toBe(false);
    expect(routeWithinZones("/portal/:id/edit", ["/portal/*/edit"])).toBe(true);
    expect(routeWithinZones("/portal/*", ["/portal"])).toBe(false);
    expect(routeWithinZones("/portal/*", ["/portal/a*"])).toBe(false);
    expect(routeWithinZones("/:section", ["/portal/*"])).toBe(false);
    expect(routeWithinZones("/*", ["/portal/*"])).toBe(false);
    expect(routeWithinZones("/*", ["/*"])).toBe(true);
    expect(routeWithinZones("/", ["/*"])).toBe(true);
    expect(routeWithinZones("/", ["/portal/*"])).toBe(false);
    expect(routeWithinZones("/shop/:id", ["/portal/*", "/shop/*"])).toBe(true);
    expect(routeWithinZones("/files/:name", ["/files/*.pdf"])).toBe(false);
    expect(() => routeWithinZones("/a", ["a"])).toThrow(TypeError);
  });

  const graph: DataGraph = {
    v: 0,
    app: "example",
    nodes: [
      { kind: "input", id: "in:chat", labels: ["portal-chat"], source: "body", sdk: true },
      {
        kind: "output",
        id: "out:chat",
        labels: ["portal-chat"],
        sink: "host",
        target: "chat.example",
      },
      { kind: "step", id: "step:terms", labels: ["portal-terms"] },
    ],
    edges: [{ from: "in:chat", to: "out:chat" }],
    entries: [
      { kind: "api", method: "POST", path: "/portal/chat/send", inputs: ["in:chat"], runs: [] },
      { kind: "api", method: "POST", path: "/api/chat", inputs: ["in:chat"], runs: [] },
      { kind: "page", method: "GET", path: "/portal/*", inputs: [], runs: ["step:terms"] },
      { kind: "page", method: "GET", path: "/:page", inputs: [], runs: ["step:terms"] },
      { kind: "queue", at: "src/queue.ts#consume", inputs: ["in:chat"], runs: [] },
    ],
  };

  test("code of a zoned declaration may run only on routes inside its zones", async () => {
    const declarations = await snapshots(POLICY);
    const map = await routeMap(graph);
    expect(routeZoneIssues(map.routes, declarations)).toEqual([
      { method: "GET", path: "/:page", declaration: "portal-terms" },
      { method: "POST", path: "/api/chat", declaration: "portal-chat" },
    ]);
    expect(routeZoneIssues(map.routes, [])).toEqual([]);
  });

  test("the graph is not valid then; queue and scheduled entries are not routes", async () => {
    const declarations = await snapshots(POLICY);
    expect(validateGraph(graph, declarations)).toEqual([
      {
        code: "outside_zone",
        entry: "GET /:page",
        label: "portal-terms",
        message: "Entry GET /:page can reach portal-terms outside its zones",
      },
      {
        code: "outside_zone",
        entry: "POST /api/chat",
        label: "portal-chat",
        message: "Entry POST /api/chat can reach portal-chat outside its zones",
      },
    ]);
    // With IDs alone the zones are not known and nothing is judged.
    expect(validateGraph(graph, ["portal-chat", "portal-terms"])).toEqual([]);
    expect(activeDeclarations(declarations, "/portal/x").map((entry) => entry.id)).toEqual([
      "account",
      "ads",
      "portal-terms",
    ]);
  });
});

describe("what the middleware reports and shows (§12)", () => {
  test("a write outside a zone is a finding; code outside a zone is drift", () => {
    const finding = {
      kind: "cookie",
      decision: "outside_zone",
      name: "chat_id",
      pattern: "chat_*",
      declaration: "portal-chat",
      where: { path: "/shop", source: "set_cookie" },
      count: 1,
      seenAt: at(0),
    };
    expect(v.is(FindingSchema, finding)).toBe(true);
    expect(v.is(FindingSchema, { ...finding, decision: "elsewhere" })).toBe(false);
    for (const kind of ["processed_outside_zone", "route_outside_zone"]) {
      expect(
        v.is(DriftReportSchema, {
          kind,
          method: "GET",
          path: "/shop",
          declarations: ["portal-chat"],
          policyVersion: 3,
          count: 1,
          seenAt: at(0),
        }),
        kind,
      ).toBe(true);
    }
  });

  test("the consent page of a zone renders only what it presents", () => {
    const policy = examplePolicy(POLICY);
    const rendered = renderPolicy(policy, {
      variables: {},
      jurisdiction: DE,
      only: ["portal-terms"],
    });
    if (!rendered.ok) throw new Error("Expected a rendering");
    expect(rendered.view.parts).toEqual([
      { kind: "text", markdown: "# Policy" },
      { kind: "declaration", id: "portal-terms" },
    ]);
    expect(rendered.view.categories.flatMap((category) => category.declarations)).toMatchObject([
      { id: "portal-terms", optional: false, zones: ["/portal/*"] },
    ]);
    const all = renderPolicy(policy, { variables: {}, jurisdiction: DE });
    expect(all.ok && all.view.parts).toHaveLength(5);
  });
});
