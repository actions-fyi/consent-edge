import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  canonicalGraph,
  compareDeclarations,
  DataGraphSchema,
  declarationsForRequest,
  normalizeRequestPath,
  detectDrift,
  diffGraph,
  entryKey,
  formatLock,
  hashGraph,
  isDataPath,
  isRequestEntry,
  LOCK_FILE_NAME,
  parseLock,
  routeMap,
  RouteMapSchema,
  RoutePathSchema,
  validateGraph,
  type DataGraph,
  type DeclarationDiff,
  type GraphNode,
  type RouteMap,
} from "../src/index.ts";
import { h, policyOf, prng, shuffle, snapshots } from "./fixtures.ts";

const IDS = ["account", "perf", "ads"];

/** The graph of a small app: a sign-up, a tracked page view, and a merge of both into an export. */
function graph(change: (draft: DataGraph) => void = () => {}): DataGraph {
  const draft: DataGraph = {
    v: 0,
    app: "example",
    nodes: [
      {
        id: "in:signup.email",
        kind: "input",
        labels: ["account"],
        source: "body",
        name: "email",
        sdk: true,
        at: "src/signup.ts#post",
      },
      { id: "step:normalise", kind: "step", labels: ["account"] },
      { id: "out:users", kind: "output", labels: ["account"], sink: "store", target: "d1:users" },
      {
        id: "in:view.path",
        kind: "input",
        labels: ["perf"],
        source: "headers",
        name: "referer",
        sdk: true,
      },
      {
        id: "out:analytics",
        kind: "output",
        labels: ["perf"],
        sink: "host",
        target: "eu.analytics.example",
      },
      { id: "step:profile", kind: "step", labels: ["account", "perf"] },
      { id: "out:export", kind: "output", labels: ["account", "perf"], sink: "response" },
    ],
    edges: [
      { from: "in:signup.email", to: "step:normalise" },
      { from: "step:normalise", to: "out:users" },
      { from: "in:view.path", to: "out:analytics" },
      { from: "step:normalise", to: "step:profile" },
      { from: "in:view.path", to: "step:profile" },
      { from: "step:profile", to: "out:export" },
    ],
    entries: [
      { kind: "api", method: "POST", path: "/api/signup", inputs: ["in:signup.email"], runs: [] },
      { kind: "page", method: "GET", path: "/shop/:id", inputs: ["in:view.path"], runs: [] },
      { kind: "page", method: "GET", path: "/", inputs: [], runs: [] },
    ],
  };
  change(draft);
  return draft;
}

function codes(input: unknown, declarations: string[] = IDS): string[] {
  return validateGraph(input, declarations).map((issue) => issue.code);
}

describe("the data-path graph (§13)", () => {
  test("the example is valid", () => {
    expect(v.is(DataGraphSchema, graph())).toBe(true);
    expect(validateGraph(graph(), IDS)).toEqual([]);
    expect(
      validateGraph(
        graph(),
        IDS.map((id) => ({ id })),
      ),
    ).toEqual([]);
  });

  test("the canonical form does not depend on the order the analyzer found things in", async () => {
    const random = prng(11);
    const hash = await hashGraph(graph());
    for (let round = 0; round < 10; round++) {
      const shuffled = graph((draft) => {
        draft.nodes = shuffle(draft.nodes, random);
        draft.edges = [
          ...shuffle(draft.edges, random),
          draft.edges[0] as DataGraph["edges"][number],
        ];
        draft.entries = shuffle(draft.entries, random);
      });
      expect(canonicalGraph(shuffled)).toEqual(canonicalGraph(graph()));
      expect(await hashGraph(shuffled)).toBe(hash);
    }
    expect(canonicalGraph(graph()).nodes.map((node) => node.id)).toEqual(
      graph()
        .nodes.map((node) => node.id)
        .toSorted(),
    );
  });

  test.each<[string, (draft: DataGraph) => void, string[]]>([
    [
      "every path is labelled",
      (draft) => ((draft.nodes[1] as GraphNode).labels = []),
      ["unlabelled", "label_dropped"],
    ],
    [
      "every label names a declaration",
      (draft) => {
        for (const node of draft.nodes)
          if (node.labels.includes("perf"))
            node.labels = node.labels.map((label) => (label === "perf" ? "tracking" : label));
      },
      ["unknown_label", "unknown_label", "unknown_label", "unknown_label"],
    ],
    [
      "labels are consistent where paths merge",
      (draft) => ((draft.nodes[5] as GraphNode).labels = ["account"]),
      ["label_dropped"],
    ],
    [
      "a label cannot be dropped on the way out",
      (draft) => ((draft.nodes[6] as GraphNode).labels = ["account"]),
      ["label_dropped"],
    ],
    [
      "inputs are not read around the SDK",
      (draft) => {
        const node = draft.nodes[3];
        if (node?.kind === "input") node.sdk = false;
      },
      ["input_around_sdk"],
    ],
    [
      "node IDs are unique",
      (draft) => draft.nodes.push(draft.nodes[1] as GraphNode),
      ["duplicate_node"],
    ],
    [
      "edges name nodes",
      (draft) => draft.edges.push({ from: "step:normalise", to: "nowhere" }),
      ["unknown_node"],
    ],
    [
      "no edge from a node to itself",
      (draft) => draft.edges.push({ from: "step:profile", to: "step:profile" }),
      ["self_edge"],
    ],
    [
      "nothing flows into an input",
      (draft) => draft.edges.push({ from: "step:normalise", to: "in:signup.email" }),
      ["wrong_direction"],
    ],
    [
      "nothing flows out of an output",
      (draft) => draft.edges.push({ from: "out:users", to: "step:profile" }),
      ["wrong_direction"],
    ],
    [
      "entries are unique",
      (draft) =>
        draft.entries.push({ kind: "api", method: "GET", path: "/", inputs: [], runs: [] }),
      ["duplicate_entry"],
    ],
    [
      "an entry's inputs are input nodes",
      (draft) =>
        draft.entries.push({
          kind: "api",
          method: "PUT",
          path: "/x",
          inputs: ["step:profile", "missing"],
          runs: [],
        }),
      ["unknown_input", "unknown_input"],
    ],
    [
      "what an entry runs are steps and outputs",
      (draft) =>
        draft.entries.push({
          kind: "api",
          method: "PUT",
          path: "/x",
          inputs: [],
          runs: ["in:view.path", "missing", "step:profile", "out:users"],
        }),
      ["unknown_run", "unknown_run"],
    ],
    [
      "queue and scheduled entries are unique by kind and place",
      (draft) =>
        draft.entries.push(
          { kind: "queue", at: "src/index.ts#default", inputs: [], runs: [] },
          { kind: "scheduled", at: "src/index.ts#default", inputs: [], runs: [] },
          { kind: "queue", at: "src/index.ts#default", inputs: ["in:view.path"], runs: [] },
        ),
      ["duplicate_entry"],
    ],
  ])("validity: %s", (_name, change, expected) => {
    expect(codes(graph(change))).toEqual(expected);
  });

  test("queue and scheduled handlers are entries, after the request entries", () => {
    const withHandlers = graph((draft) => {
      draft.entries.unshift(
        { kind: "scheduled", at: "src/index.ts#default", inputs: [], runs: ["out:users"] },
        { kind: "queue", at: "src/z.ts#default", inputs: ["in:view.path"], runs: [] },
        { kind: "queue", at: "src/index.ts#default", inputs: [], runs: [] },
      );
    });
    expect(validateGraph(withHandlers, IDS)).toEqual([]);
    expect(canonicalGraph(withHandlers).entries.map(entryKey)).toEqual([
      "GET /",
      "POST /api/signup",
      "GET /shop/:id",
      "queue src/index.ts#default",
      "queue src/z.ts#default",
      "scheduled src/index.ts#default",
    ]);
    expect(withHandlers.entries.map(isRequestEntry)).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
    ]);
    expect(withHandlers.entries.map(isDataPath)).toEqual([true, true, false, true, true, false]);
    // A handler entry has no method or path, and a request entry no place.
    expect(
      codes(
        graph((draft) => {
          (draft.entries as unknown[]).push({
            kind: "queue",
            method: "GET",
            path: "/",
            inputs: [],
          });
        }),
      ),
    ).toContain("schema");
  });

  test("the inputs and runs of an entry are sorted, each once", () => {
    const canonical = canonicalGraph(
      graph((draft) => {
        draft.entries.push({
          kind: "api",
          method: "PUT",
          path: "/x",
          inputs: ["in:view.path", "in:signup.email", "in:view.path"],
          runs: ["step:profile", "out:users", "step:profile"],
        });
      }),
    );
    expect(canonical.entries.find((entry) => entryKey(entry) === "PUT /x")).toMatchObject({
      inputs: ["in:signup.email", "in:view.path"],
      runs: ["out:users", "step:profile"],
    });
  });

  test("the dropped label is named", () => {
    const issues = validateGraph(
      graph((draft) => ((draft.nodes[5] as GraphNode).labels = ["account"])),
      IDS,
    );
    expect(issues).toEqual([
      {
        code: "label_dropped",
        from: "in:view.path",
        node: "step:profile",
        label: "perf",
        message: "The label perf of in:view.path is dropped at step:profile",
      },
    ]);
  });

  test("the shape is strict", () => {
    expect(codes({ ...graph(), extra: 1 })).toEqual(["schema"]);
    expect(codes(graph((draft) => ((draft.nodes[0] as GraphNode).labels = ["b", "a"])))).toEqual([
      "schema",
    ]);
    expect(codes(null)).toEqual(["schema"]);
  });

  test("route path patterns", () => {
    for (const good of [
      "/",
      "/api/items",
      "/api/items/:id",
      "/assets/*",
      "/*",
      "/a.b/c-d_e/~f",
      "/:a/:b",
    ]) {
      expect(v.is(RoutePathSchema, good), good).toBe(true);
    }
    for (const bad of [
      "",
      "api",
      "/a/",
      "/a//b",
      "/a/*/b",
      "/a/:",
      "/a/:1",
      "/a b",
      "/a?x=1",
      "/a/**",
      "/a*",
    ]) {
      expect(v.is(RoutePathSchema, bad), bad).toBe(false);
    }
  });
});

describe("the lock file (§13)", () => {
  test("has one canonical form", async () => {
    expect(LOCK_FILE_NAME).toBe("consentedge.lock.json");
    const declarations = await snapshots(
      policyOf([
        "id: perf\noptional: true\nowner: person\ncategory: measurement",
        "id: account\noptional: false\nowner: person",
      ]),
    );
    const lock = { v: 0 as const, graph: graph(), declarations };
    const text = formatLock(lock);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).toContain('\n  "declarations": [\n    {\n      "block": "sha256:');
    const shuffled = {
      v: 0 as const,
      graph: graph((draft) => {
        draft.nodes.reverse();
        draft.edges.reverse();
        draft.entries.reverse();
      }),
      declarations: declarations.toReversed(),
    };
    expect(formatLock(shuffled)).toBe(text);
    const parsed = parseLock(text);
    expect(parsed.ok && formatLock(parsed.lock)).toBe(text);
    expect(parsed.ok && parsed.lock.declarations.map((entry) => entry.id)).toEqual([
      "account",
      "perf",
    ]);
  });

  test("a damaged lock file is reported with paths", () => {
    expect(parseLock("{")).toEqual({ ok: false, issues: [{ path: "", message: "Not JSON" }] });
    const broken = parseLock(
      JSON.stringify({ v: 0, graph: { ...graph(), app: "Example" }, declarations: [] }),
    );
    expect(broken.ok ? [] : broken.issues.map((issue) => issue.path)).toEqual(["graph.app"]);
  });
});

function unchanged(...ids: string[]): DeclarationDiff {
  return {
    declarations: ids.map((declaration) => ({
      declaration,
      status: "unchanged" as const,
      change: "unchanged" as const,
      optional: declaration !== "account",
    })),
  };
}

function changed(
  diff: DeclarationDiff,
  id: string,
  change: "editorial" | "additive" | "breaking",
): DeclarationDiff {
  return {
    declarations: diff.declarations.map((entry) =>
      entry.declaration === id ? { ...entry, status: "changed" as const, change } : entry,
    ),
  };
}

describe("diffGraph (§13)", () => {
  test("equal graphs have no difference, whatever their order", () => {
    expect(
      diffGraph(
        graph(),
        graph((draft) => {
          draft.nodes = draft.nodes.toReversed();
        }),
      ),
    ).toEqual({ differences: [] });
  });

  test("without a stored graph everything is added", () => {
    const { differences } = diffGraph(null, graph());
    expect(differences).toHaveLength(7 + 6 + 3);
    expect(new Set(differences.map((difference) => difference.change))).toEqual(new Set(["added"]));
  });

  test("it is generic: nodes, edges and entries are compared by key and content", () => {
    const after = graph((draft) => {
      draft.nodes.push({
        id: "out:crm",
        kind: "output",
        labels: ["account", "ads"],
        sink: "host",
        target: "crm.example",
      });
      draft.edges.push({ from: "step:normalise", to: "out:crm" });
      draft.edges.shift();
      const node = draft.nodes[4];
      if (node?.kind === "output") node.target = "us.analytics.example";
      draft.entries = draft.entries.filter((entry) => entryKey(entry) !== "GET /");
      (draft.entries[1] as DataGraph["entries"][number]).inputs = [];
    });
    expect(diffGraph(graph(), after).differences).toEqual([
      {
        element: "node",
        change: "changed",
        key: "out:analytics",
        nodes: ["out:analytics"],
        touches: ["perf"],
      },
      {
        element: "node",
        change: "added",
        key: "out:crm",
        nodes: ["out:crm"],
        touches: ["account", "ads"],
      },
      {
        element: "edge",
        change: "removed",
        key: "in:signup.email -> step:normalise",
        nodes: ["in:signup.email", "step:normalise"],
        touches: ["account"],
      },
      {
        element: "edge",
        change: "added",
        key: "step:normalise -> out:crm",
        nodes: ["out:crm", "step:normalise"],
        touches: ["account", "ads"],
      },
      { element: "entry", change: "removed", key: "GET /", nodes: [], touches: [] },
      {
        element: "entry",
        change: "changed",
        key: "GET /shop/:id",
        nodes: ["in:view.path"],
        touches: ["perf"],
      },
    ]);
  });

  test("a changed label touches the declarations before and after", () => {
    const after = graph((draft) => ((draft.nodes[4] as GraphNode).labels = ["ads"]));
    expect(diffGraph(graph(), after).differences).toEqual([
      {
        element: "node",
        change: "changed",
        key: "out:analytics",
        nodes: ["out:analytics"],
        touches: ["ads", "perf"],
      },
    ]);
  });

  test("an entry touches what it reads and what it runs; handlers are entries like any other", () => {
    const after = graph((draft) => {
      draft.entries.push(
        { kind: "api", method: "POST", path: "/rebuild", inputs: [], runs: ["out:analytics"] },
        {
          kind: "queue",
          at: "src/index.ts#default",
          inputs: ["in:signup.email"],
          runs: ["out:analytics"],
        },
      );
    });
    expect(diffGraph(graph(), after).differences).toEqual([
      {
        element: "entry",
        change: "added",
        key: "POST /rebuild",
        nodes: ["out:analytics"],
        touches: ["perf"],
      },
      {
        element: "entry",
        change: "added",
        key: "queue src/index.ts#default",
        nodes: ["in:signup.email", "out:analytics"],
        touches: ["account", "perf"],
      },
    ]);
  });
});

describe("detectDrift (§13): one rule", () => {
  const all = unchanged("account", "perf", "ads");

  test("no difference, no drift", () => {
    expect(detectDrift(diffGraph(graph(), graph()), all)).toEqual({
      ok: true,
      drift: [],
      raise: [],
      tier: null,
    });
  });

  test("a changed path without a declaration change is drift", () => {
    const after = graph((draft) => {
      const node = draft.nodes[4];
      if (node?.kind === "output") node.target = "us.analytics.example";
    });
    const result = detectDrift(diffGraph(graph(), after), all);
    expect(result).toEqual({
      ok: false,
      drift: [
        {
          difference: {
            element: "node",
            change: "changed",
            key: "out:analytics",
            nodes: ["out:analytics"],
            touches: ["perf"],
          },
          reason: "declaration_unchanged",
          declaration: "perf",
          tier: "breaking",
        },
      ],
      raise: [],
      tier: "breaking",
    });
  });

  test("the same difference with a breaking change of the declaration is matched", () => {
    const after = graph((draft) => {
      const node = draft.nodes[4];
      if (node?.kind === "output") node.target = "us.analytics.example";
    });
    expect(detectDrift(diffGraph(graph(), after), changed(all, "perf", "breaking"))).toEqual({
      ok: true,
      drift: [],
      raise: [],
      tier: null,
    });
  });

  test("a breaking difference whose declaration changed less: the revision must be raised", () => {
    const after = graph((draft) => {
      const node = draft.nodes[4];
      if (node?.kind === "output") node.target = "us.analytics.example";
    });
    expect(detectDrift(diffGraph(graph(), after), changed(all, "perf", "editorial"))).toEqual({
      ok: false,
      drift: [],
      raise: ["perf"],
      tier: null,
    });
  });

  test("a new labelled path without a declaration is drift", () => {
    const after = graph((draft) => {
      draft.nodes.push({
        id: "out:chat",
        kind: "output",
        labels: ["chat"],
        sink: "host",
        target: "chat.example",
      });
    });
    const result = detectDrift(diffGraph(graph(), after), all);
    expect(result.drift.map((entry) => [entry.reason, entry.declaration, entry.tier])).toEqual([
      ["unknown_declaration", "chat", "breaking"],
    ]);
  });

  test("a new unlabelled path is drift", () => {
    const after = graph((draft) => {
      draft.nodes.push({ id: "in:raw", kind: "input", labels: [], source: "query", sdk: false });
    });
    const result = detectDrift(diffGraph(graph(), after), all);
    expect(result.drift).toEqual([
      {
        difference: {
          element: "node",
          change: "added",
          key: "in:raw",
          nodes: ["in:raw"],
          touches: [],
        },
        reason: "unlabelled",
        tier: "breaking",
      },
    ]);
  });

  test("an entry without inputs is no data path: it comes, changes and goes without drift", () => {
    const more = graph((draft) => {
      draft.entries.push(
        { kind: "api", method: "GET", path: "/health", inputs: [], runs: [] },
        { kind: "scheduled", at: "src/index.ts#default", inputs: [], runs: [] },
      );
      (draft.entries[2] as DataGraph["entries"][number]).kind = "api";
    });
    const diff = diffGraph(graph(), more);
    expect(diff.differences.map((entry) => [entry.change, entry.key, entry.nodes])).toEqual([
      ["changed", "GET /", []],
      ["added", "GET /health", []],
      ["added", "scheduled src/index.ts#default", []],
    ]);
    const none = { ok: true, drift: [], raise: [], tier: null };
    expect(detectDrift(diff, all)).toEqual(none);
    expect(detectDrift(diffGraph(more, graph()), all)).toEqual(none);
    // The first lock of an app whose only route reads nothing.
    const bare: DataGraph = {
      v: 0,
      app: "example",
      nodes: [],
      edges: [],
      entries: [{ kind: "api", method: "GET", path: "/health", inputs: [], runs: [] }],
    };
    expect(detectDrift(diffGraph(null, bare), { declarations: [] })).toEqual(none);
  });

  test("an entry that starts to read or run something is a data path again", () => {
    const reads = graph((draft) => {
      (draft.entries[2] as DataGraph["entries"][number]).inputs = ["in:view.path"];
    });
    expect(detectDrift(diffGraph(graph(), reads), all).drift.map((entry) => entry.reason)).toEqual([
      "declaration_unchanged",
    ]);
    const runs = graph((draft) => {
      (draft.entries[2] as DataGraph["entries"][number]).runs = ["out:users"];
    });
    const result = detectDrift(diffGraph(graph(), runs), all);
    expect(result.drift.map((entry) => [entry.reason, entry.declaration, entry.tier])).toEqual([
      ["declaration_unchanged", "account", "additive"],
    ]);
    expect(detectDrift(diffGraph(graph(), runs), changed(all, "account", "editorial")).ok).toBe(
      true,
    );
    // An entry whose only node has no label is not "no data path".
    const unlabelled = graph((draft) => {
      draft.nodes.push({ id: "step:raw", kind: "step", labels: [] });
      draft.entries.push({
        kind: "api",
        method: "GET",
        path: "/raw",
        inputs: [],
        runs: ["step:raw"],
      });
    });
    expect(
      detectDrift(diffGraph(graph(), unlabelled), all).drift.map((entry) => [
        entry.difference.element,
        entry.reason,
      ]),
    ).toEqual([
      ["node", "unlabelled"],
      ["entry", "unlabelled"],
    ]);
  });

  test("whether it is breaking follows from what the difference touches", () => {
    const required = graph((draft) => {
      draft.nodes.push({
        id: "out:audit",
        kind: "output",
        labels: ["account"],
        sink: "store",
        target: "d1:audit",
      });
      draft.edges.push({ from: "step:normalise", to: "out:audit" });
    });
    const result = detectDrift(diffGraph(graph(), required), all);
    expect(result.tier).toBe("additive");
    expect(new Set(result.drift.map((entry) => entry.tier))).toEqual(new Set(["additive"]));
    expect(detectDrift(diffGraph(graph(), required), changed(all, "account", "additive")).ok).toBe(
      true,
    );

    const removal = graph((draft) => {
      draft.nodes = draft.nodes.filter((node) => node.id !== "out:analytics");
      draft.edges = draft.edges.filter((edge) => edge.to !== "out:analytics");
    });
    const removed = detectDrift(diffGraph(graph(), removal), all);
    expect(removed.tier).toBe("editorial");
    expect(removed.drift).toHaveLength(2);
    expect(detectDrift(diffGraph(graph(), removal), changed(all, "perf", "editorial")).ok).toBe(
      true,
    );
  });

  test("a difference that touches several declarations needs each of them to change", () => {
    const after = graph((draft) => {
      const node = draft.nodes[6];
      if (node?.kind === "output") node.sink = "store";
    });
    const diff = diffGraph(graph(), after);
    expect(
      detectDrift(diff, changed(all, "perf", "breaking")).drift.map((entry) => entry.declaration),
    ).toEqual(["account"]);
    expect(
      detectDrift(diff, changed(changed(all, "perf", "breaking"), "account", "editorial")).ok,
    ).toBe(true);
  });

  test("a new declaration with its new path is matched and needs no revision", async () => {
    const before = await snapshots(policyOf(["id: account\noptional: false\nowner: person"]));
    const next = await snapshots(
      policyOf([
        "id: account\noptional: false\nowner: person",
        "id: chat\noptional: true\nowner: person\ncategory: functionality",
      ]),
    );
    const after = graph((draft) => {
      draft.nodes.push({
        id: "out:chat",
        kind: "output",
        labels: ["chat"],
        sink: "host",
        target: "chat.example",
      });
    });
    const comparison = compareDeclarations(before, next);
    expect(detectDrift(diffGraph(graph(), after), comparison)).toEqual({
      ok: true,
      drift: [],
      raise: [],
      tier: null,
    });
  });

  test("with the real comparison: widening an optional declaration without raising its revision", async () => {
    const perf = "id: perf\noptional: true\nowner: person\ncategory: measurement";
    const before = await snapshots(policyOf([perf]));
    const after = graph((draft) => {
      draft.nodes.push({
        id: "out:cdn",
        kind: "output",
        labels: ["perf"],
        sink: "host",
        target: "cdn.example",
      });
    });
    const diff = diffGraph(graph(), after);
    const textOnly = compareDeclarations(
      before,
      before.map((entry) => ({ ...entry, block: h("1") })),
    );
    expect(detectDrift(diff, textOnly).raise).toEqual(["perf"]);
    const widened = compareDeclarations(
      before,
      await snapshots(policyOf([`${perf}\nhosts: cdn.example\nrevision: 2`])),
    );
    expect(detectDrift(diff, widened)).toMatchObject({ ok: true, raise: [] });
  });
});

describe("the route map (§13)", () => {
  test("projects every endpoint and page onto the declarations its inputs can reach", async () => {
    const map = await routeMap(graph());
    expect(map).toEqual({
      v: 0,
      app: "example",
      graph: await hashGraph(graph()),
      routes: [
        { kind: "page", method: "GET", path: "/", inputs: [], declarations: [] },
        {
          kind: "api",
          method: "POST",
          path: "/api/signup",
          inputs: [
            {
              id: "in:signup.email",
              source: "body",
              name: "email",
              declarations: ["account", "perf"],
            },
          ],
          declarations: ["account", "perf"],
        },
        {
          kind: "page",
          method: "GET",
          path: "/shop/:id",
          inputs: [
            {
              id: "in:view.path",
              source: "headers",
              name: "referer",
              declarations: ["account", "perf"],
            },
          ],
          declarations: ["account", "perf"],
        },
      ],
    });
    expect(v.is(RouteMapSchema, map)).toBe(true);
    expect(v.is(RouteMapSchema, JSON.parse(JSON.stringify(map)))).toBe(true);
  });

  test("an input reaches only what lies downstream of it, also through cycles", async () => {
    const simple = graph((draft) => {
      draft.edges = draft.edges.filter((edge) => edge.to !== "step:profile");
      draft.edges.push({ from: "out:users", to: "step:normalise" });
    });
    const map = await routeMap(simple);
    expect(map.routes.map((route) => route.declarations)).toEqual([[], ["account"], ["perf"]]);
  });

  test("a route also reaches what its code runs without an input", async () => {
    const withRuns = graph((draft) => {
      draft.nodes.push(
        { id: "step:rebuild", kind: "step", labels: ["ads"] },
        { id: "out:index", kind: "output", labels: ["ads"], sink: "store", target: "kv:index" },
      );
      draft.edges.push({ from: "step:rebuild", to: "out:index" });
      (draft.entries[2] as DataGraph["entries"][number]).runs = ["step:rebuild"];
      (draft.entries[1] as DataGraph["entries"][number]).runs = ["out:analytics"];
    });
    expect(validateGraph(withRuns, IDS)).toEqual([]);
    const map = await routeMap(withRuns);
    expect(
      map.routes.map((route) => [route.path, route.inputs.length, route.declarations]),
    ).toEqual([
      ["/", 0, ["ads"]],
      ["/api/signup", 1, ["account", "perf"]],
      ["/shop/:id", 1, ["account", "perf"]],
    ]);
    expect(declarationsForRequest(map, "GET", "/")?.declarations).toEqual(["ads"]);
  });

  test("only request entries are routes; the hash is of the whole graph", async () => {
    const withHandlers = graph((draft) => {
      draft.entries.push(
        { kind: "queue", at: "src/index.ts#default", inputs: ["in:view.path"], runs: [] },
        { kind: "scheduled", at: "src/index.ts#default", inputs: [], runs: ["out:users"] },
      );
    });
    const map = await routeMap(withHandlers);
    expect(map.routes).toEqual((await routeMap(graph())).routes);
    expect(map.graph).toBe(await hashGraph(withHandlers));
    expect(map.graph).not.toBe(await hashGraph(graph()));
    expect(v.is(RouteMapSchema, map)).toBe(true);
    expect(
      v.is(RouteMapSchema, {
        ...map,
        routes: [{ kind: "queue", method: "GET", path: "/", inputs: [], declarations: [] }],
      }),
    ).toBe(false);
  });

  const map: Pick<RouteMap, "routes"> = {
    routes: [
      ["GET", "/", ["home"]],
      ["GET", "/shop/:id", ["item"]],
      ["GET", "/shop/sale", ["sale"]],
      ["POST", "/shop/:id", ["buy"]],
      ["ALL", "/shop/*", ["shop-any"]],
      ["GET", "/shop/:id/reviews", ["reviews"]],
      ["GET", "/assets/*", []],
      ["ALL", "/api/*", ["api"]],
      ["GET", "/api/*", ["api-get"]],
    ].map(([method, path, declarations]) => ({
      kind: "api" as const,
      method: method as "GET",
      path: path as string,
      inputs: [],
      declarations: declarations as string[],
    })),
  };
  const lookup = (method: string, path: string): string[] | undefined =>
    declarationsForRequest(map, method, path)?.declarations;

  test.each<[string, string, string[] | undefined]>([
    ["GET", "/", ["home"]],
    ["GET", "/?utm=1", ["home"]],
    ["GET", "/shop/42", ["item"]],
    ["GET", "/shop/42/", ["item"]],
    ["GET", "/shop/42?ref=a#top", ["item"]],
    ["GET", "/shop/sale", ["sale"]],
    ["POST", "/shop/42", ["buy"]],
    ["DELETE", "/shop/42", ["shop-any"]],
    ["GET", "/shop/42/reviews", ["reviews"]],
    ["GET", "/shop/42/reviews/3", ["shop-any"]],
    ["GET", "/shop", ["shop-any"]],
    ["HEAD", "/shop/42", ["item"]],
    ["get", "/shop/42", ["item"]],
    ["GET", "/assets/app.js", []],
    ["GET", "/api/x", ["api-get"]],
    ["HEAD", "/api/x", ["api-get"]],
    ["PUT", "/api/x", ["api"]],
    ["GET", "/Shop/42", undefined],
    ["GET", "/unknown", undefined],
    ["POST", "/", undefined],
  ])("%s %s reaches %j", (method, path, expected) => {
    expect(lookup(method, path)).toEqual(expected);
  });

  test("the answer names the route; a path is not decoded", () => {
    expect(declarationsForRequest(map, "GET", "/shop/a%2Fb")?.route.path).toBe("/shop/:id");
    expect(declarationsForRequest({ routes: [] }, "GET", "/")).toBeUndefined();
  });

  test("an escaped spelling of a path is the same path", () => {
    expect(normalizeRequestPath("/api/%74rack?x=%41#f")).toBe("/api/track");
    expect(normalizeRequestPath("/a%2Fb/c%252e/%c3%a9/é/a b")).toBe(
      "/a%2Fb/c%252e/%C3%A9/%C3%A9/a%20b",
    );
    expect(normalizeRequestPath("/it%27s/%7e/")).toBe("/it's/~/");
    expect(normalizeRequestPath("/")).toBe("/");
    // Normalising twice changes nothing.
    for (const path of ["/a%2Fb/c%252e", "/x%25y", "/%2A/%3Aid"]) {
      expect(normalizeRequestPath(normalizeRequestPath(path) as string)).toBe(
        normalizeRequestPath(path),
      );
    }
    for (const broken of ["/a%", "/a%2", "/a%zz", "relative", ""]) {
      expect(normalizeRequestPath(broken)).toBeUndefined();
    }
  });

  test("a route is found under every spelling a router would decode", () => {
    const routes = [
      {
        kind: "api" as const,
        method: "POST" as const,
        path: "/api/track",
        inputs: [],
        declarations: ["analytics"],
      },
    ];
    for (const path of ["/api/track", "/api/track/", "/api/%74rack", "/%61pi/trac%6B?x=1"]) {
      expect(declarationsForRequest({ routes }, "POST", path)?.declarations, path).toEqual([
        "analytics",
      ]);
    }
    // These are other paths for a router as well.
    for (const path of ["/API/track", "/api//track", "/api/track;x=1", "/api%2Ftrack"]) {
      expect(declarationsForRequest({ routes }, "POST", path), path).toBeUndefined();
    }
    expect(declarationsForRequest({ routes }, "POST", "/api/track%")).toBeUndefined();
  });
});
