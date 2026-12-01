import { expect, test } from "vitest";
import { DEFAULT_SITE_SETTINGS } from "@consentedge/schema";
import {
  consentTo,
  declaration,
  respondRefused,
  userConsentTo,
  type ConsentAnswer,
} from "../src/index.ts";
import { Refused } from "../src/refused.ts";
import { sync } from "../src/sync.ts";
import { DAY, person, world, type World } from "./support/harness.ts";

const visit = declaration("members-area")(() => "noted");

function ask(
  w: World,
  id: string,
  path: string,
  consent?: string,
): Promise<{ area: ConsentAnswer; chat: ConsentAnswer }> {
  return w
    .call(
      { session: { user: id }, path, ...(consent === undefined ? {} : { consent }) },
      async () => ({
        area: await consentTo("members-area"),
        chat: await consentTo("members-chat"),
      }),
    )
    .then((result) => result.value);
}

test("a declaration with zones is entitled only on a path inside them", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["members-chat"], { presented: ["members-area"] });
  await sync(w.inst);
  // From the app's own records, without a consent header.
  expect(await ask(w, id, "/members/chat/7")).toEqual({
    area: { declaration: "members-area", entitled: true, reason: "ok" },
    chat: { declaration: "members-chat", entitled: true, reason: "ok" },
  });
  expect(await ask(w, id, "/members/files")).toMatchObject({
    area: { entitled: true },
    chat: { entitled: false, reason: "outside_zone" },
  });
  expect(await ask(w, id, "/pricing")).toMatchObject({
    area: { entitled: false, reason: "outside_zone" },
    chat: { entitled: false, reason: "outside_zone" },
  });
  // The path is taken as zones see it: normalised, and without a final slash.
  expect(await ask(w, id, "/members/ch%61t/")).toMatchObject({ chat: { entitled: true } });

  // The middleware decided for the path of the request: its word counts for its party.
  const inside = await w.gate.header(w.core, person(id), { path: "/members/chat/7" });
  const outside = await w.gate.header(w.core, person(id), { path: "/pricing" });
  expect(await ask(w, id, "/members/chat/7", inside)).toMatchObject({
    area: { entitled: true },
    chat: { entitled: true },
  });
  expect(await ask(w, id, "/pricing", outside)).toMatchObject({
    area: { entitled: false, reason: "outside_zone" },
    chat: { entitled: false, reason: "outside_zone" },
  });
});

test("a required declaration with zones counts once it was presented", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), []);
  await sync(w.inst);
  const before = await w.call({ session: { user: id }, path: "/members" }, async () => ({
    area: await consentTo("members-area"),
    step: await visit(),
  }));
  expect(before.value.area).toMatchObject({ entitled: false, reason: "not_presented" });
  expect(before.value.step).toMatchObject({ declaration: "members-area", reason: "not_presented" });

  w.clock.now += 1000;
  await w.core.consent(person(id), [], { presented: ["members-area"] });
  await sync(w.inst);
  const after = await w.call({ session: { user: id }, path: "/members" }, () => visit());
  expect(after.value).not.toBeInstanceOf(Refused);

  // A new policy version was presented to nobody yet.
  await w.core.approve(w.core.inForce?.content ?? "");
  await sync(w.inst);
  expect(await ask(w, id, "/members")).toMatchObject({ area: { reason: "not_presented" } });
});

test("outside a request the question is about the site as a whole", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["members-chat"], { presented: ["members-area"] });
  await sync(w.inst);
  const { value } = await w.call({ path: "/pricing" }, () => userConsentTo(id, "members-chat"));
  expect(value).toEqual({ declaration: "members-chat", entitled: true, reason: "ok" });
});

test("outside its zones a declaration is not available: the refusal answers 404", async () => {
  const response = respondRefused(new Refused("members-chat", "outside_zone"));
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({
    reason: "outside_zone",
    declarations: ["members-chat"],
  });
  expect(respondRefused(new Refused("members-area", "not_presented")).status).toBe(403);
});

test("the site's periods come from core: a consent expires after the validity", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["newsletter"]);
  await sync(w.inst);
  const reason = async (): Promise<string> =>
    (await w.call({ session: { user: id } }, () => consentTo("newsletter"))).value.reason;

  // Until core has named the periods, the default validity of a year counts.
  w.clock.now += 300 * DAY;
  expect(await reason()).toBe("ok");

  // Inside the ask-again lead the consent still counts, up to the hard expiry.
  w.core.settings = {
    ...DEFAULT_SITE_SETTINGS,
    rightsSections: [],
    validity: "P310D",
    askAgainLead: "P30D",
  };
  await sync(w.inst);
  expect(await reason()).toBe("ok");
  w.clock.now += 11 * DAY;
  expect(await reason()).toBe("consent_expired");

  // The answer is a new consent record of the same party; it starts a new validity.
  await w.core.consent(person(id), ["newsletter"]);
  await sync(w.inst);
  expect(await reason()).toBe("ok");
});
