import { verifyEventId } from "@consentedge/schema";
import { expect, test } from "vitest";
import { InvalidEventError, UnknownDeclarationError } from "../src/index.ts";
import { ACME, ALICE, BOB, harness, NEWSLETTER, POLICY } from "./support/fixtures.ts";

test("a recorded event is a valid protocol event with the manifest's revision and section", async () => {
  const h = await harness();
  await h.ce.sync();
  const event = await h.ce.grant({
    subject: ALICE,
    purpose: NEWSLETTER,
    policy: POLICY,
    context: { locale: "de", region: "DE" },
  });
  expect(event).toEqual({
    id: event.id,
    v: 0,
    type: "granted",
    subject: ALICE,
    actor: ALICE,
    authority: ["consent.manage"],
    purpose: NEWSLETTER,
    revision: 1,
    section: h.generated.manifest.purposes[0]?.section?.hash,
    policy: POLICY,
    occurredAt: "2026-11-29T10:00:00.000Z",
    origin: "app",
    context: { locale: "de", region: "DE" },
  });
  expect(await verifyEventId(event)).toBe(true);
  expect(await h.ce.events(ALICE)).toEqual([event]);
  // Recording the same event twice stores it once.
  await h.ce.grant({
    subject: ALICE,
    purpose: NEWSLETTER,
    policy: POLICY,
    context: { locale: "de", region: "DE" },
  });
  expect(await h.ce.events(ALICE)).toHaveLength(1);
  expect((await h.ce.status()).outbox.pending).toBe(1);
});

test("events that would not be valid are refused before anything is stored", async () => {
  const h = await harness();
  await h.ce.sync();
  const refused: Promise<unknown>[] = [
    // Devices are the gate's subjects.
    h.ce.grant({ subject: "device:sub_3kTm", purpose: NEWSLETTER }),
    h.ce.grant({ subject: "person:other/alice", purpose: NEWSLETTER }),
    // An organisation cannot act by itself.
    h.ce.grant({ subject: ACME, purpose: NEWSLETTER }),
    // The asserted authority has to cover the action.
    h.ce.grant({ subject: ACME, purpose: NEWSLETTER, actor: BOB, authority: ["data.request"] }),
    h.ce.noticeShown({ subject: ACME, document: "privacy_notice", policy: POLICY, actor: BOB }),
    // No free text anywhere: the context takes a locale and a region only.
    h.ce.grant({
      subject: ALICE,
      purpose: NEWSLETTER,
      context: { locale: "de", note: "from 203.0.113.9" } as { locale: string },
    }),
  ];
  for (const attempt of refused) await expect(attempt).rejects.toBeInstanceOf(InvalidEventError);

  await expect(h.ce.grant({ subject: ALICE, purpose: "example/unknown" })).rejects.toBeInstanceOf(
    UnknownDeclarationError,
  );
  await expect(h.ce.accept({ subject: ALICE, document: "terms" })).rejects.toBeInstanceOf(
    UnknownDeclarationError,
  );
  await expect(
    h.ce.noticeShown({ subject: ALICE, document: "privacy_notice" }),
  ).rejects.toBeInstanceOf(UnknownDeclarationError);
  expect(await h.ce.events(ALICE)).toEqual([]);
  expect(await h.ce.events(ACME)).toEqual([]);
});

test("notices are recorded for persons and organisations", async () => {
  const h = await harness();
  await h.ce.sync();
  expect(
    await h.ce.noticeShown({ subject: ALICE, document: "privacy_notice", policy: POLICY }),
  ).toMatchObject({ type: "notice_shown", subject: ALICE, document: "privacy_notice" });
  const forOrganisation = await h.ce.noticeShown({
    subject: ACME,
    document: "privacy_notice",
    policy: POLICY,
    actor: BOB,
    authority: ["privacy.manage"],
  });
  expect(forOrganisation).toMatchObject({ subject: ACME, actor: BOB });
  // A document can be accepted explicitly before core has announced its version.
  expect(
    await h.ce.accept({ subject: ALICE, document: "terms", policy: POLICY, revision: 3 }),
  ).toMatchObject({ type: "accepted", revision: 3 });
});
