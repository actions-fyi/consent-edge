import { expect, test } from "vitest";
import { PROCESSED_HEADER } from "@consentedge/schema";
import {
  declaration,
  isRefused,
  label,
  LabelError,
  open,
  outbound,
  Refused,
  type Labelled,
} from "../src/index.ts";
import { reveal, seal } from "../src/labelled.ts";
import { sync } from "../src/sync.ts";
import { compose, Mailer, runs, track, type Draft } from "./support/app.ts";
import { build } from "./support/consentedge.build.ts";
import { DAY, person, world } from "./support/harness.ts";

const USER = seal({ email: "a@example.test", locale: "de-DE" }, ["account"]);
const EDITION = seal({ title: "May" }, ["catalogue"]);

function unwrap<T>(value: Labelled<T, string> | Refused): T {
  if (isRefused(value)) throw new Error(`refused: ${value.reason}`);
  return reveal(value);
}

test("a wrapped function runs for a party that consented, and its result carries every label", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["newsletter"]);
  const before = runs.compose;
  const { response, value } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    () => compose(USER, EDITION),
  );
  expect(runs.compose).toBe(before + 1);
  expect(isRefused(value)).toBe(false);
  expect((value as Labelled<Draft, string>).labels).toEqual(["account", "catalogue", "newsletter"]);
  expect(unwrap(value)).toEqual({ to: "a@example.test", subject: "Neu: May" });
  expect(response.headers.get(PROCESSED_HEADER)).toBe("account, catalogue, newsletter");
});

test("without consent the code does not run and the result is a typed refusal", async () => {
  const w = await world();
  const id = w.user();
  const before = runs.compose;
  const { response, value } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    () => compose(USER, EDITION),
  );
  expect(runs.compose).toBe(before);
  expect(value).toBeInstanceOf(Refused);
  expect(value).toMatchObject({ declaration: "newsletter", reason: "consent_missing" });
  // The header is there and empty: the request processed nothing.
  expect(response.headers.get(PROCESSED_HEADER)).toBe("");
});

test("the refusal says why: declined, withdrawn, expired", async () => {
  const w = await world();
  const reasonFor = async (id: string): Promise<unknown> => {
    const { value } = await w.call(
      { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
      () => compose(USER, EDITION),
    );
    return isRefused(value) ? value.reason : "ran";
  };
  const declined = w.user();
  await w.core.consent(person(declined), []);
  expect(await reasonFor(declined)).toBe("consent_declined");

  const withdrawn = w.user();
  await w.core.consent(person(withdrawn), ["newsletter"], { at: w.clock.now - DAY });
  await w.core.withdrawal(person(withdrawn), ["newsletter"]);
  expect(await reasonFor(withdrawn)).toBe("consent_withdrawn");

  const expired = w.user();
  await w.core.consent(person(expired), ["newsletter"], { at: w.clock.now - 366 * DAY });
  expect(await reasonFor(expired)).toBe("consent_expired");

  const granted = w.user();
  await w.core.consent(person(granted), ["newsletter"]);
  expect(await reasonFor(granted)).toBe("ran");
});

test("a declaration limited to jurisdictions does not run elsewhere", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["performance-tracking"]);
  const run = async (country: string, region?: string, gpc = false): Promise<unknown> => {
    const consent = await w.gate.header(w.core, person(id), {
      country,
      ...(region === undefined ? {} : { region }),
      gpc,
    });
    const { value } = await w.call({ session: { user: id }, consent }, () => track("/pricing"));
    return isRefused(value) ? value.reason : unwrap(value);
  };
  expect(await run("DE")).toEqual({ path: "/pricing" });
  expect(await run("US", "CA")).toEqual({ path: "/pricing" });
  expect(await run("BR")).toBe("not_in_jurisdiction");
  expect(await run("US", "NY")).toBe("not_in_jurisdiction");
  // Global Privacy Control refuses measurement in California.
  expect(await run("US", "CA", true)).toBe("gpc_refused");
});

test("a dependency that is not entitled refuses the declaration that needs it", async () => {
  const w = await world({}, { inForce: false });
  // In the version in force the catalogue applies in California only.
  await w.core.approve(build.privacy, (declarations) =>
    declarations.map((entry) =>
      entry.id === "catalogue" ? { ...entry, jurisdiction: ["US-CA"] } : entry,
    ),
  );
  const id = w.user();
  await w.core.consent(person(id), ["newsletter"]);
  await sync(w.inst);
  const { value } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    () => compose(USER, EDITION),
  );
  expect(value).toMatchObject({
    declaration: "newsletter",
    reason: "dependency_not_entitled",
    dependency: "catalogue",
  });
});

test("a declaration no approved version offers does not run", async () => {
  const w = await world({}, { inForce: false });
  await w.core.approve(build.privacy, (declarations) =>
    declarations.filter((entry) => entry.id !== "newsletter"),
  );
  const id = w.user();
  await sync(w.inst);
  const { value } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    () => compose(USER, EDITION),
  );
  expect(value).toMatchObject({ declaration: "newsletter", reason: "declaration_not_offered" });

  // Before the app has read the version in force, the middleware's word is all there is.
  const fresh = await world({}, { inForce: false });
  await fresh.core.approve(build.privacy, (declarations) =>
    declarations.filter((entry) => entry.id !== "newsletter"),
  );
  const other = fresh.user();
  const result = await fresh.call(
    { session: { user: other }, consent: await fresh.gate.header(fresh.core, person(other)) },
    () => compose(USER, EDITION),
  );
  expect(isRefused(result.value)).toBe(true);
});

test("a refusal passes through the steps that follow", async () => {
  const w = await world();
  const id = w.user();
  const before = runs.deliver;
  const { value } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    async () => {
      const draft = await compose(USER, EDITION);
      return new Mailer().deliver(draft as Labelled<Draft, "newsletter">);
    },
  );
  expect(value).toMatchObject({ declaration: "newsletter", reason: "consent_missing" });
  expect(runs.deliver).toBe(before);
  expect(w.outbound).toEqual([]);
});

test("a decorated member opens its inputs, sends to a declared host and labels its result", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["newsletter"]);
  const { response, value } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    async () => {
      const draft = await compose(USER, EDITION);
      if (isRefused(draft)) return draft;
      return new Mailer().deliver(draft);
    },
  );
  expect(unwrap(value)).toBe(202);
  expect((value as Labelled<number, string>).labels).toEqual([
    "account",
    "catalogue",
    "newsletter",
  ]);
  expect(w.outbound).toEqual([
    { url: "https://mailer.example/send", body: '{"to":"a@example.test","subject":"Neu: May"}' },
  ]);
  expect(response.headers.get(PROCESSED_HEADER)).toBe("account, catalogue, newsletter");
});

test("a decorated member is refused like a wrapped function, and keeps `this`", async () => {
  const w = await world();
  const id = w.user();
  class Counter {
    count = 0;
    @declaration("newsletter")
    async bump(): Promise<Labelled<number, "newsletter"> | Refused> {
      this.count++;
      return label(this.count);
    }
  }
  const counter = new Counter();
  const consent = await w.gate.header(w.core, person(id));
  const refused = await w.call({ session: { user: id }, consent }, () => counter.bump());
  expect(refused.value).toMatchObject({ reason: "consent_missing" });
  expect(counter.count).toBe(0);

  await w.core.consent(person(id), ["newsletter"]);
  const ran = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    () => counter.bump(),
  );
  expect(unwrap(ran.value)).toBe(1);
  expect(counter.count).toBe(1);
});

test("data cannot go into code of a declaration that does not depend on its labels", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["newsletter", "performance-tracking"]);
  const consent = await w.gate.header(w.core, person(id));
  const before = runs.track;
  const draft = seal("/from-a-draft", ["newsletter"]);
  await expect(
    w.call({ session: { user: id }, consent }, () =>
      // @ts-expect-error performance-tracking does not depend on newsletter
      track(draft),
    ),
  ).rejects.toMatchObject({
    name: "LabelError",
    violation: "outside_reach",
    declarations: ["newsletter"],
  });
  expect(runs.track).toBe(before);

  // The same holds for a value opened by hand inside the code.
  const sneaky = declaration("performance-tracking")(() => open(draft));
  await expect(w.call({ session: { user: id }, consent }, () => sneaky())).rejects.toBeInstanceOf(
    LabelError,
  );
});

test("opening, labelling and outbound requests need declaration code", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["newsletter"]);
  const consent = await w.gate.header(w.core, person(id));
  const input = { session: { user: id }, consent };
  await expect(w.call(input, () => open(USER))).rejects.toMatchObject({
    violation: "outside_declaration",
  });
  await expect(w.call(input, () => label(1))).rejects.toMatchObject({
    violation: "outside_declaration",
  });
  await expect(w.call(input, () => outbound("https://mailer.example/"))).rejects.toMatchObject({
    violation: "outside_declaration",
  });

  const elsewhere = declaration("newsletter")(() => outbound("https://evil.example/collect"));
  await expect(w.call(input, () => elsewhere())).rejects.toMatchObject({
    violation: "undeclared_host",
    declarations: ["newsletter"],
  });
  expect(w.outbound).toEqual([]);
});

test("code inside a declaration can run further steps, and their refusal is its result", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["newsletter"]);
  const outer = declaration("account")(() => compose(USER, EDITION));
  const { value } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    () => outer(),
  );
  // The inner step ran; its result is labelled data that `account` cannot hold, and comes out
  // labelled with everything that went in.
  expect((value as Labelled<unknown, string>).labels).toEqual([
    "account",
    "catalogue",
    "newsletter",
  ]);

  const other = w.user();
  const refused = await w.call(
    { session: { user: other }, consent: await w.gate.header(w.core, person(other)) },
    () => outer(),
  );
  expect(refused.value).toMatchObject({ declaration: "newsletter", reason: "consent_missing" });
});

test("declaration code outside the wrapped handlers has no party to check", async () => {
  await expect(compose(USER, EDITION)).rejects.toMatchObject({ name: "ScopeError" });
});
