import { describe, expect, test } from "vitest";
import {
  AuthError,
  computeMinimumTier,
  fetchJwks,
  isDownloadUrl,
  isTransientRejection,
  matchesCiRepository,
  matchesCiTrust,
  MAX_JWKS_KEYS,
  MAX_JWKS_LENGTH,
  recordRefusal,
  RequestStatusResponseSchema,
  signIdentityToken,
  generateEd25519KeyPair,
  validateManifest,
  type CiTokenClaims,
  type IdentityTokenClaims,
  type ManifestInput,
} from "../src/index.ts";
import * as v from "valibot";
import { exampleManifest, firstPurpose, firstStore, manifest } from "./fixtures.ts";

const member = "person:example/8841";
const admin = "person:example/admin";

describe("who may record what (legal rules C9, N2; protocol §8)", () => {
  test("consent for a person is that person's own act", () => {
    expect(recordRefusal({ type: "granted", subject: member, actor: member })).toBeNull();
    expect(recordRefusal({ type: "granted", subject: member, actor: admin })).toBe(
      "not_the_data_subject",
    );
    expect(recordRefusal({ type: "granted", subject: member })).toBe("not_the_data_subject");
    // An organisation acts through a person; a device has no actor.
    expect(
      recordRefusal({ type: "granted", subject: "org:example/inst_1", actor: admin }),
    ).toBeNull();
    expect(recordRefusal({ type: "granted", subject: "device:sub_3kTm" })).toBeNull();
    // Stopping is never refused for who does it.
    expect(recordRefusal({ type: "withdrawn", subject: member, actor: admin })).toBeNull();
  });

  test("the event type fits the instrument of the purpose", () => {
    const act = (type: "granted" | "withdrawn" | "objected") => ({
      type,
      subject: member,
      actor: member,
    });
    expect(recordRefusal(act("granted"), "consent")).toBeNull();
    expect(recordRefusal(act("withdrawn"), "consent")).toBeNull();
    expect(recordRefusal(act("objected"), "legitimate_interest")).toBeNull();
    expect(recordRefusal(act("objected"), "source_terms")).toBeNull();
    // A later `withdrawn` or `granted` would undo an objection: the last event decides.
    expect(recordRefusal(act("withdrawn"), "legitimate_interest")).toBe("wrong_instrument");
    expect(recordRefusal(act("granted"), "source_terms")).toBe("wrong_instrument");
    expect(recordRefusal(act("objected"), "consent")).toBe("wrong_instrument");
    expect(recordRefusal(act("objected"), "contract")).toBe("wrong_instrument");
    // Without the purpose at hand only the rules about persons apply.
    expect(recordRefusal(act("withdrawn"))).toBeNull();
  });

  test("the privacy notice is shown, never accepted", () => {
    const base = { subject: member, actor: member };
    expect(recordRefusal({ ...base, type: "accepted", document: "privacy_notice" })).toBe(
      "not_acceptable",
    );
    expect(recordRefusal({ ...base, type: "accepted", document: "terms" })).toBeNull();
    expect(recordRefusal({ ...base, type: "notice_shown", document: "privacy_notice" })).toBeNull();
  });

  test("which rejections are worth offering again", () => {
    expect(isTransientRejection("in_the_future")).toBe(true);
    expect(isTransientRejection("unknown_purpose")).toBe(true);
    expect(isTransientRejection("not_the_data_subject")).toBe(false);
    expect(isTransientRejection("missing_authority")).toBe(false);
  });
});

describe("the revision rule cannot be bypassed (§4; legal rule C8)", () => {
  const consent = (draft: ManifestInput): void => {
    firstPurpose(draft).instrument = "consent";
    firstPurpose(draft).revision = 3;
  };
  const without = manifest((draft) => {
    draft.purposes = [];
    draft.stores = [];
  });

  test("a purpose declared again after removal is breaking and starts above its old revision", () => {
    const history = { "example/ai-summaries": 3 };
    const same = computeMinimumTier(without, manifest(consent), { history });
    expect(same.tier).toBe("breaking");
    expect(same.reasons.map((reason) => reason.code)).toEqual(["purpose_readded"]);
    expect(same.errors.map((error) => error.code)).toEqual(["revision_not_above_history"]);

    const raised = computeMinimumTier(
      without,
      manifest((draft) => {
        consent(draft);
        firstPurpose(draft).revision = 4;
      }),
      { history },
    );
    expect([raised.tier, raised.errors]).toEqual(["breaking", []]);
    // Without a history it is a new purpose, as before.
    expect(computeMinimumTier(without, manifest(consent)).tier).toBe("additive");
    // Names on `Object.prototype` are not history.
    expect(computeMinimumTier(without, manifest(consent), { history: {} }).errors).toEqual([]);
  });

  test("an item a store newly keeps for a purpose widens the purpose", () => {
    const before = manifest(consent);
    const after = manifest((draft) => {
      consent(draft);
      firstStore(draft).items["contact.phone"] = ["example/ai-summaries"];
    });
    const result = computeMinimumTier(before, after);
    expect(result.reasons).toContainEqual({
      tier: "breaking",
      code: "stored_item_added",
      purpose: "example/ai-summaries",
      subject: "contact.phone",
    });
    expect(result.errors.map((error) => error.code)).toEqual(["breaking_without_revision"]);

    // Additive when the instrument is not consent.
    const plain = computeMinimumTier(
      manifest(),
      manifest((draft) => {
        firstStore(draft).items["contact.phone"] = ["example/ai-summaries"];
      }),
    );
    expect([plain.tier, plain.errors]).toEqual(["additive", []]);
    // An item the purpose already declared storing is not new.
    const declared = computeMinimumTier(
      manifest((draft) => {
        draft.stores = [];
      }),
      manifest(),
    );
    expect(declared.reasons.map((reason) => reason.code)).not.toContain("stored_item_added");
  });

  test("a consent purpose names the section the consent is given against", () => {
    const draft = exampleManifest();
    firstPurpose(draft).instrument = "consent";
    delete firstPurpose(draft).section;
    const result = validateManifest(draft);
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.errors.map((issue) => [issue.code, issue.path])).toEqual([
      ["consent_without_section", "purposes.0.section"],
    ]);
    // Other instruments may go without.
    const other = exampleManifest();
    delete firstPurpose(other).section;
    expect(validateManifest(other).ok).toBe(true);
  });
});

describe("hardening of what other parties send", () => {
  test("a download link is an https URL", () => {
    const status = (url: string) => ({
      id: "r1",
      kind: "export",
      status: "completed",
      download: { url, expiresAt: "2026-12-01T00:00:00.000Z" },
    });
    expect(v.is(RequestStatusResponseSchema, status("https://app.example/export/1"))).toBe(true);
    expect(v.is(RequestStatusResponseSchema, status("http://localhost:8787/export/1"))).toBe(true);
    for (const url of [
      "javascript:alert(document.domain)",
      "http://app.example/export/1",
      "data:text/html,x",
      "ftp://app.example/x",
    ]) {
      expect(isDownloadUrl(url)).toBe(false);
      expect(v.is(RequestStatusResponseSchema, status(url))).toBe(false);
    }
  });

  test("a claims error names the path, never the value", async () => {
    const pair = await generateEd25519KeyPair();
    const claims = {
      iss: "example",
      sub: member,
      sbj: member,
      auth: ["alice@example.com free text"],
      exp: 1,
      jti: "j",
    } as unknown as IdentityTokenClaims;
    const error = await signIdentityToken(claims, { privateKey: pair.privateKey, kid: "k" }).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).message).toContain("auth.0");
    expect((error as AuthError).message).not.toContain("alice");
  });

  test("a CI trust rule can pin the repository and owner IDs", () => {
    const claims: CiTokenClaims = {
      iss: "https://token.actions.githubusercontent.com",
      aud: "https://core.example",
      repository: "Acme/App",
      ref: "refs/heads/main",
      repository_id: "1001",
      repository_owner_id: "77",
      exp: 1,
    };
    const rule = { repository: "acme/app", ref: "refs/heads/main" };
    expect(matchesCiTrust(claims, rule)).toBe(true);
    expect(matchesCiTrust(claims, { ...rule, repositoryId: "1001", ownerId: "77" })).toBe(true);
    // The name was registered again by somebody else.
    expect(
      matchesCiTrust({ ...claims, repository_id: "2002" }, { ...rule, repositoryId: "1001" }),
    ).toBe(false);
    expect(
      matchesCiRepository({ ...claims, repository_owner_id: "78" }, { ...rule, ownerId: "77" }),
    ).toBe(false);
    const { repository_id: _id, ...unnamed } = claims;
    expect(matchesCiTrust(unnamed, { ...rule, repositoryId: "1001" })).toBe(false);
  });

  test("a key set is bounded in size and number of keys, and only public members are kept", async () => {
    const key = {
      kty: "OKP",
      crv: "Ed25519",
      x: "abc",
      kid: "k1",
      d: "private",
      extra: "x".repeat(10),
    };
    const serve = (document: unknown) => async () => ({
      ok: true,
      status: 200,
      json: async () => document,
      text: async () => JSON.stringify(document),
    });
    expect(await fetchJwks("https://app.example/jwks", serve({ keys: [key], more: 1 }))).toEqual({
      keys: [{ kty: "OKP", crv: "Ed25519", x: "abc", kid: "k1" }],
    });
    const many = { keys: Array.from({ length: MAX_JWKS_KEYS + 1 }, () => key) };
    const large = { keys: [{ ...key, extra: "x".repeat(MAX_JWKS_LENGTH) }] };
    for (const document of [many, large]) {
      const error = await fetchJwks("https://app.example/jwks", serve(document)).catch(
        (thrown: unknown) => thrown,
      );
      expect((error as AuthError).code).toBe("jwks_unavailable");
    }
  });
});
