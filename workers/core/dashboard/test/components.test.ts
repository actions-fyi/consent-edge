import type { Component } from "svelte";
import { render } from "svelte/server";
import { expect, test } from "vitest";
import { decodeTrace, parsePrivacyMd } from "@consentedge/schema";
import Comparison from "../src/admin/components/Comparison.svelte";
import DeclarationFacts from "../src/admin/components/DeclarationFacts.svelte";
import DeclarationForm from "../src/admin/components/DeclarationForm.svelte";
import ProofReplay from "../src/admin/components/ProofReplay.svelte";
import SourceEditor from "../src/admin/components/SourceEditor.svelte";
import DiffView from "../src/shared/components/DiffView.svelte";
import Markdown from "../src/shared/components/Markdown.svelte";
import Toggle from "../src/shared/components/Toggle.svelte";
import { diffSections } from "../src/shared/lib/diff.ts";
import { policySections } from "../src/shared/lib/policy-diff.ts";
import DeclarationCard from "../src/user/components/DeclarationCard.svelte";
import Guidance from "../src/user/components/Guidance.svelte";
import { declaration } from "./choice-view.test.ts";
import { POLICY } from "./fixtures.ts";

/** The rendered markup without the comments Svelte uses as anchors. */
function html(component: unknown, props: Record<string, unknown>): string {
  return render(component as Component<Record<string, unknown>>, { props }).body.replaceAll(
    /<!--.*?-->/g,
    "",
  );
}

test("section text is rendered as elements, never as markup", () => {
  const body = html(Markdown, {
    text: "## Title\n\nA <script>alert(1)</script> and <img src=x onerror=alert(1)> with **bold**.\n\n- [site](https://example.org)\n- [bad](javascript:alert(1))",
  });
  expect(body).not.toContain("<script>");
  expect(body).not.toContain("<img");
  expect(body).toContain("&lt;script>alert(1)&lt;/script>");
  expect(body).toContain("<strong>bold</strong>");
  expect(body).toContain('<a href="https://example.org" rel="noopener noreferrer">site</a>');
  expect(body).not.toContain("javascript:");
});

test("headings fit under the view's own, whatever depth the author used", () => {
  expect(html(Markdown, { text: "## Title\n\n### Part", level: 2 })).toMatch(
    /<h2>Title<\/h2>.*<h3>Part<\/h3>/s,
  );
  expect(html(Markdown, { text: "# Title", level: 4 })).toContain("<h4>Title</h4>");
  expect(html(Markdown, { text: "###### Deep\n\n# Top", level: 5 })).toContain("<h6>Deep</h6>");
});

test("a comparison names every change in words and marks changed words", () => {
  const changes = diffSections(
    [
      { hash: "1", text: "Kept for 90 days." },
      { hash: "2", text: "Gone section about cookies." },
    ],
    [
      { hash: "3", text: "Kept for 2 years." },
      { hash: "4", text: "Entirely new part on invoices here." },
    ],
  );
  const body = html(DiffView, { changes });
  expect(body).toContain("Sections changed: 1. Added: 1. Removed: 1. Unchanged: 0.");
  expect(body).toContain('data-kind="changed"');
  expect(body).toContain('data-kind="added"');
  expect(body).toContain('data-kind="removed"');
  expect(body).toMatch(/<del><span class="visually-hidden">deleted: <\/span>90 days\.<\/del>/);
  expect(body).toMatch(/<ins><span class="visually-hidden">inserted: <\/span>2 years\.<\/ins>/);
});

test("unchanged sections are shown only on request", () => {
  const same = [{ hash: "1", text: "The same text." }];
  const changes = diffSections(same, same);
  expect(html(DiffView, { changes })).toContain("The text is the same.");
  expect(html(DiffView, { changes, showUnchanged: true })).toContain("The same text.");
});

test("a switch is a switch with a name and its state", () => {
  const body = html(Toggle, { checked: true, label: "Consent to: Newsletter", onchange: () => {} });
  expect(body).toContain('role="switch"');
  expect(body).toContain('aria-checked="true"');
  expect(body).toContain('aria-label="Consent to: Newsletter"');
  expect(body).toContain(">On</span>");
});

test("a changed declaration is named in the comparison", () => {
  const changes = diffSections(
    policySections(POLICY),
    policySections(POLICY.replace("cookies: _stats_*", "cookies: _ga, _stats_*")),
  );
  const body = html(DiffView, { changes });
  expect(body).toContain("Sections changed: 1. Added: 0. Removed: 0. Unchanged: 4.");
  expect(body).toContain("Changed: <code>analytics</code>");
  expect(body).toMatch(/<ins><span class="visually-hidden">inserted: <\/span>_ga, <\/ins>/);
});

const noop = async (): Promise<void> => {};

test("the text of a block stands next to its switch, and describes it", () => {
  const body = html(DeclarationCard, {
    declaration: declaration(),
    mayConsent: true,
    onallow: noop,
    onwithdraw: noop,
  });
  expect(body).toContain('<h3 id="declaration-newsletter-title">Newsletter</h3>');
  expect(body).toContain("Once a month we send you <strong>news</strong>.");
  expect(body).toContain('role="switch"');
  expect(body).toContain('aria-label="Allow: Newsletter"');
  expect(body).toContain('aria-checked="false"');
  expect(body).toContain(
    'aria-describedby="declaration-newsletter-text declaration-newsletter-state"',
  );
  expect(body).toContain("You have not decided yet. It stays off until you switch it on.");
  expect(body).toContain('data-state="none"');
  // Allowing and withdrawing are the same single control: no second button, no dialog trigger.
  expect(body.match(/<button/g)).toHaveLength(1);
});

test("an allowed declaration is on and says since when", () => {
  const body = html(DeclarationCard, {
    declaration: declaration({ choice: "granted" }),
    mayConsent: true,
    since: "2026-11-29T12:00:00.000Z",
    onallow: noop,
    onwithdraw: noop,
  });
  expect(body).toContain('aria-checked="true"');
  expect(body).toContain("Allowed");
  expect(body).toMatch(/You allowed this on .*2026\./);
});

test("every state of a grant is put in words", () => {
  const words = {
    declined: "You did not allow this when you were asked.",
    withdrawn: "You withdrew your consent.",
    outdated: "your consent no longer counts",
    expired: "Your consent has run out.",
  } as const;
  for (const [choice, text] of Object.entries(words)) {
    const body = html(DeclarationCard, {
      declaration: declaration({ choice: choice as keyof typeof words }),
      mayConsent: true,
      onallow: noop,
      onwithdraw: noop,
    });
    expect(body, choice).toContain(text);
    expect(body, choice).toContain('aria-checked="false"');
  }
});

test("a required declaration has no switch and says why", () => {
  const body = html(DeclarationCard, {
    declaration: declaration({ id: "account", optional: false, canChoose: false }),
    mayConsent: true,
    onallow: noop,
    onwithdraw: noop,
  });
  expect(body).not.toContain('role="switch"');
  expect(body).toContain("Always active");
  expect(body).toContain("It does not depend on consent.");
  expect(body).toContain('data-state="required"');
});

test("a switch that cannot be used is disabled and says why", () => {
  const member = html(DeclarationCard, {
    declaration: declaration({ choice: "granted" }),
    mayConsent: false,
    onallow: noop,
    onwithdraw: noop,
  });
  expect(member).toContain("disabled");
  expect(member).toContain("This sign-in cannot change it.");
  const party = html(DeclarationCard, {
    declaration: declaration({ canChoose: false }),
    mayConsent: true,
    onallow: noop,
    onwithdraw: noop,
  });
  expect(party).toContain("disabled");
  expect(party).toContain("It is decided for an organisation by its representatives");
});

test("what Global Privacy Control refuses can still be allowed here", () => {
  const body = html(DeclarationCard, {
    declaration: declaration({ gpcRefused: true }),
    mayConsent: true,
    onallow: noop,
    onwithdraw: noop,
  });
  expect(body).toContain("Refused by your browser\u2019s".replace("\u2019", "'"));
  expect(body).toContain("You can still allow it here");
  expect(body).not.toMatch(/<button[^>]*role="switch"[^>]*disabled/);
});

test("an allowed declaration that waits for another one says so", () => {
  const body = html(DeclarationCard, {
    declaration: declaration({ choice: "granted" }),
    mayConsent: true,
    needs: ["Your profile"],
    onallow: noop,
    onwithdraw: noop,
  });
  expect(body).toContain("This works only together with: Your profile.");
});

test("erasing the data of one part is offered only where the view allows it", () => {
  const without = html(DeclarationCard, {
    declaration: declaration(),
    mayConsent: true,
    onallow: noop,
    onwithdraw: noop,
  });
  expect(without).not.toContain("Erase the data of this part");
  const withIt = html(DeclarationCard, {
    declaration: declaration(),
    mayConsent: true,
    onallow: noop,
    onwithdraw: noop,
    onerase: noop,
  });
  expect(withIt).toContain("Erase the data of this part");
});

test("a comparison lists reasons with their tiers, broken rules, and who is asked again", () => {
  const body = html(Comparison, {
    comparison: {
      reasons: [
        {
          tier: "breaking",
          code: "cookie_pattern_added",
          declaration: "analytics",
          subject: "_ga",
        },
        { tier: "editorial", code: "text_changed", declaration: "newsletter" },
      ],
      errors: [{ code: "breaking_without_revision", declaration: "analytics", message: "…" }],
      notes: [],
      askAgain: ["analytics"],
      text: "unchanged",
    },
  });
  expect(body).toContain('role="alert"');
  expect(body).toContain("A breaking change needs the declaration\u2019s".replace("\u2019", "'"));
  expect(body).toMatch(/badge danger">Breaking<\/span>/);
  expect(body).toContain("Cookie pattern added");
  expect(body).toContain("<code>_ga</code>");
  expect(body).toContain("Text of the block changed");
  expect(body).toContain("People who allowed these are asked again:");
});

test("a revision raised by itself is a note in the comparison, not a broken rule", () => {
  const body = html(Comparison, {
    comparison: {
      reasons: [{ tier: "breaking", code: "revision_raised", declaration: "analytics" }],
      errors: [],
      notes: [
        {
          code: "revision_raised_without_breaking_change",
          declaration: "analytics",
          message: "…",
        },
      ],
      askAgain: ["analytics"],
      text: "unchanged",
    },
  });
  expect(body).not.toContain('role="alert"');
  expect(body).toContain('data-testid="comparison-notes"');
  expect(body).toContain("It counts as a new revision");
  expect(body).toContain("<code>analytics</code>");
  expect(body).toContain("People who allowed these are asked again:");
});

test("a comparison without reasons says what kind of nothing it is", () => {
  const none = { reasons: [], errors: [], notes: [], askAgain: [] };
  expect(html(Comparison, { comparison: { ...none, text: "unchanged" }, first: true })).toContain(
    "This is the first version",
  );
  expect(html(Comparison, { comparison: { ...none, text: "editorial" } })).toContain(
    "only the text outside the declarations",
  );
  expect(html(Comparison, { comparison: { ...none, text: "unchanged" } })).toContain(
    "Nothing changed.",
  );
});

const PROOF = {
  v: 0,
  surface: "consent_page",
  trace: "s400,0,600;m250,300,880;m16,310,900;d120,312,905;u85,312,905",
  dropped: 0,
  summary: {
    durationMs: 871,
    samples: 5,
    pointerMoves: 2,
    touchMoves: 0,
    scrolls: 1,
    keys: 0,
    longestGapMs: 400,
    maxScrollY: 600,
    inputs: ["pointer"],
  },
  viewport: { width: 1280, height: 720 },
  policyEnd: 1200,
  endReached: true,
  button: {
    id: "allow_selected",
    text: "Allow selected",
    rect: { x: 280, y: 890, width: 160, height: 40 },
  },
  activation: "pointer",
  landing: { x: 312, y: 905 },
  pressedAt: 871,
  page: "0123456789abcdef0123456789abcdef",
} as const;

test("the replay draws the button within its boundaries, its text and the landing point", () => {
  const body = html(ProofReplay, { proof: PROOF, samples: decodeTrace(PROOF.trace) });
  // To scale, in page coordinates: the window scrolled to 600 shows down to 1320.
  expect(body).toContain('viewBox="0 0 1280 1320"');
  expect(body).toMatch(
    /<rect class="replay-button pressed"[^>]*x="280" y="890" width="160" height="40"/,
  );
  expect(body).toMatch(/<text class="replay-button-text"[^>]*>Allow selected<\/text>/);
  expect(body).toMatch(/<circle class="replay-landing"[^>]*cx="312" cy="905"/);
  expect(body).toMatch(/<line class="replay-end"[^>]*y1="1200" y2="1200"/);
  expect(body).toMatch(/<rect class="replay-viewport" x="0" y="600" width="1280" height="720"/);
  expect(body).toContain('points="300,880 310,900 312,905 312,905"');
  // It opens at its end, the press, and can be played from the start.
  expect(body).toContain("0.9 s of 0.9 s");
  expect(body).toContain("Samples 5 of 5. Scrolled to 600 px.");
  expect(body).toContain(">Play</button>");
});

test("a keyboard press has no landing point to draw", () => {
  const body = html(ProofReplay, {
    proof: { ...PROOF, trace: "k500,e", activation: "keyboard", landing: null, pressedAt: 500 },
    samples: decodeTrace("k500,e"),
  });
  expect(body).not.toContain('replay-landing"');
  expect(body).not.toContain("<polyline");
  expect(body).toContain("Key presses: 1.");
});

test("the declaration form shows a declaration's attributes, and is valid as it stands", () => {
  const parsed = parsePrivacyMd(POLICY);
  if (!parsed.ok) throw new Error("fixture");
  const body = html(DeclarationForm, {
    policy: parsed.policy,
    original: "analytics",
    onapply: () => {},
    oncancel: () => {},
  });
  expect(body).toMatch(/<input id="decl-id"[^>]*value="analytics"/);
  expect(body).toMatch(/<input id="decl-cookies"[^>]*value="_stats_\*"/);
  expect(body).toMatch(/<input id="decl-hosts"[^>]*value="\*\.analytics\.example"/);
  expect(body).toMatch(/<input id="decl-depends-on"[^>]*value="account"/);
  for (const field of ["storage", "scripts", "recipients", "jurisdiction", "retention"]) {
    expect(body, field).toContain(`id="decl-${field}"`);
  }
  expect(body).toContain("We count page views.");
  expect(body).toContain("The policy is valid with this declaration.");
  expect(body).not.toContain('aria-invalid="true"');
  // The other declarations are offered as what it can depend on.
  expect(body).toContain("account, newsletter");
});

test("a new declaration starts optional, and its issues wait for the first input", () => {
  const parsed = parsePrivacyMd(POLICY);
  if (!parsed.ok) throw new Error("fixture");
  const body = html(DeclarationForm, {
    policy: parsed.policy,
    original: null,
    onapply: () => {},
    oncancel: () => {},
  });
  expect(body).toContain("Add to the policy");
  expect(body).not.toContain('role="alert"');
  // It cannot be added as it is: the parser has issues with an empty declaration.
  expect(body).toMatch(/<button type="submit"[^>]*disabled/);
});

test("the editor numbers its lines and marks the ones with an issue", () => {
  const body = html(SourceEditor, { value: "a\nb\nc", id: "src", flagged: [2], invalid: true });
  expect(body).toContain("<span>1</span>");
  expect(body).toContain('<span class="flagged">2</span>');
  expect(body).toContain("<span>3</span>");
  expect(body).toContain('aria-invalid="true"');
  expect(body).toMatch(/<textarea id="src"[^>]*wrap="off"/);
});

const GUIDANCE = {
  declaration: "analytics",
  kind: "host",
  pattern: "*.analytics.example",
  text: "Sign in there and <b>delete</b> your profile.",
  link: "https://privacy.analytics.example/delete",
};

test("deletion guidance is plain text, with a link only to a web address", () => {
  expect(html(Guidance, { guidance: [] })).toBe("");
  const body = html(Guidance, { guidance: [GUIDANCE] });
  expect(body).toContain("Something is left for you to do");
  // The text comes from a policy: it is never markup.
  expect(body).toContain("Sign in there and &lt;b>delete&lt;/b> your profile.");
  expect(body).toContain('href="https://privacy.analytics.example/delete"');
  const unsafe = html(Guidance, { guidance: [{ ...GUIDANCE, link: "javascript:alert(1)" }] });
  expect(unsafe).not.toContain("javascript:");
  expect(unsafe).not.toContain("<a ");
});

test("a declaration with zones says where it is used, and shows what is left after a withdrawal", () => {
  const zoned = html(DeclarationCard, {
    declaration: declaration({ zones: ["/portal/*", "/shop/*"], choice: "withdrawn" }),
    mayConsent: true,
    guidance: [GUIDANCE],
    onallow: async () => {},
    onwithdraw: async () => {},
  });
  expect(zoned).toContain("Used only on these parts of the site:");
  expect(zoned).toMatch(/<code>\/portal\/\*<\/code>, <code>\/shop\/\*<\/code>/);
  expect(zoned).toContain('data-testid="deletion-guidance"');
  // A required declaration of a zone is needed there, and has no switch.
  const required = html(DeclarationCard, {
    declaration: declaration({ optional: false, canChoose: false, zones: ["/portal/*"] }),
    mayConsent: true,
    onallow: async () => {},
    onwithdraw: async () => {},
  });
  expect(required).toContain("Needed for using these parts of the site:");
  expect(required).not.toContain('role="switch"');
  // Without zones nothing is said: the whole site is the rule.
  const everywhere = html(DeclarationCard, {
    declaration: declaration(),
    mayConsent: true,
    onallow: async () => {},
    onwithdraw: async () => {},
  });
  expect(everywhere).not.toContain('data-testid="choice-zones"');
});

test("a version's declarations are listed with their zones and deletion rules", () => {
  const parsed = parsePrivacyMd(
    POLICY.replace(
      "cookies: _stats_*",
      'cookies: _stats_*\nzones: /shop/*\ndeletion: host *.analytics.example = user "Delete your profile there." https://privacy.analytics.example/delete',
    ).replace(
      "cookies: session",
      'cookies: session\nzones: /portal/*, /shop/*\ndeletion: store legacy-* = manual "Purge the row."',
    ),
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const body = html(DeclarationFacts, { declarations: parsed.policy.declarations });
  const row = (id: string): string =>
    new RegExp(`<tr data-declaration="${id}">.*?</tr>`, "s").exec(body)?.[0] ?? "";
  expect(row("analytics")).toContain("<code>/shop/*</code>");
  expect(row("analytics")).toContain("By the user");
  expect(row("analytics")).toContain("Delete your profile there.");
  expect(row("analytics")).toContain('href="https://privacy.analytics.example/delete"');
  // A required declaration with zones is required for those paths.
  expect(row("account")).toContain("<code>/portal/*</code>, <code>/shop/*</code>");
  expect(row("account")).toContain("Required for using these paths");
  expect(row("account")).toContain("By the privacy contact");
  expect(row("account")).toContain("Purge the row.");
  expect(row("newsletter")).toContain("the whole site");
  expect(row("newsletter")).toContain("no rule");
});

test("the declaration form has fields for zones and for deletion rules", () => {
  const parsed = parsePrivacyMd(
    POLICY.replace(
      "cookies: _stats_*",
      'cookies: _stats_*\nzones: /shop/*\ndeletion: host *.analytics.example = user "Delete your profile there." https://privacy.analytics.example/delete',
    ),
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const body = html(DeclarationForm, {
    policy: parsed.policy,
    original: "analytics",
    onapply: () => {},
    oncancel: () => {},
  });
  expect(body).toMatch(/<input id="decl-zones"[^>]*value="\/shop\/\*"/);
  expect(body).toContain('data-testid="deletion-row"');
  expect(body).toMatch(/<input id="decl-deletion-pattern-0"[^>]*value="\*\.analytics\.example"/);
  expect(body).toContain("Guidance for the user");
  expect(body).toMatch(
    /<input id="decl-deletion-link-0"[^>]*value="https:\/\/privacy\.analytics\.example\/delete"/,
  );
  expect(body).toContain("The policy is valid with this declaration.");
});
