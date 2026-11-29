import type { Component } from "svelte";
import { render } from "svelte/server";
import { expect, test } from "vitest";
import DiffView from "../src/shared/components/DiffView.svelte";
import Markdown from "../src/shared/components/Markdown.svelte";
import Toggle from "../src/shared/components/Toggle.svelte";
import { diffSections } from "../src/shared/lib/diff.ts";
import PurposeCard from "../src/user/components/PurposeCard.svelte";
import { choice } from "./purpose-view.test.ts";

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
  expect(body).toContain("Changed section");
  expect(body).toContain("New section");
  expect(body).toContain("Removed section");
  expect(body).toMatch(/<del><span class="visually-hidden">deleted: <\/span>90 days\.<\/del>/);
  expect(body).toMatch(/<ins><span class="visually-hidden">inserted: <\/span>2 years\.<\/ins>/);
});

test("unchanged sections are shown only on request", () => {
  const same = [{ hash: "1", text: "The same text." }];
  const changes = diffSections(same, same);
  expect(html(DiffView, { changes })).toContain(
    "The text is the same as in the published version.",
  );
  expect(html(DiffView, { changes, showUnchanged: true })).toContain("The same text.");
});

test("a switch is a switch with a name and its state", () => {
  const body = html(Toggle, { checked: true, label: "Consent to: Newsletter", onchange: () => {} });
  expect(body).toContain('role="switch"');
  expect(body).toContain('aria-checked="true"');
  expect(body).toContain('aria-label="Consent to: Newsletter"');
  expect(body).toContain(">On</span>");
});

test("text, purpose, retention and recipients stand next to the switch", () => {
  const body = html(PurposeCard, { choice: choice(), onchange: async () => {} });
  // One card holds the switch and everything needed to decide (legal rule N3).
  expect(body.match(/<article/g)).toHaveLength(1);
  expect(body).toContain('role="switch"');
  expect(body).toContain("Once a month we write to you.");
  expect(body).toContain("shop/newsletter");
  expect(body).toContain("based on your consent");
  expect(body).toContain("2 years");
  expect(body).toContain("mailer.example");
  expect(body).toContain("contact.email");
  // The switch is described by that information.
  expect(body).toMatch(
    /aria-describedby="purpose-shop-newsletter-about purpose-shop-newsletter-state"/,
  );
  expect(body).toContain('id="purpose-shop-newsletter-about"');
});

test("a purpose without declared retention or recipients says so", () => {
  const body = html(PurposeCard, {
    choice: choice({ retention: null, recipients: [] }),
    onchange: async () => {},
  });
  expect(body).toContain("No fixed period is declared.");
  expect(body).toContain("Nobody outside this service.");
});

test("a purpose on another basis has no switch", () => {
  const body = html(PurposeCard, {
    choice: choice({ purpose: "shop/account", instrument: "contract", optional: false }),
  });
  expect(body).not.toContain('role="switch"');
  expect(body).toContain("Always active");
  expect(body).toContain("needed for the contract with you");
  expect(body).toContain("This purpose does not rely on your consent.");
});

test("a switch that cannot be used is disabled and says why", () => {
  const body = html(PurposeCard, {
    choice: choice({ canChange: false, refusal: "not_the_data_subject" }),
    onchange: async () => {},
  });
  expect(body).toMatch(/<button[^>]*disabled/);
  expect(body).toContain("Only the person concerned can decide this");
});

test("a purpose on a legitimate interest offers the objection where core allows it", () => {
  const interest = { purpose: "shop/stats", instrument: "legitimate_interest" } as const;
  const offered = html(PurposeCard, {
    choice: choice({ ...interest, canObject: true, objectionRefusal: null }),
    onobject: async () => {},
  });
  expect(offered).toContain('data-testid="object"');
  expect(offered).toContain("with the button below");
  // Without the right to object in this session, the user is pointed to the service.
  const refused = html(PurposeCard, {
    choice: choice({ ...interest, canObject: false, objectionRefusal: "missing_authority" }),
    onobject: async () => {},
  });
  expect(refused).not.toContain('data-testid="object"');
  expect(refused).toContain("contact the service");
  // After the objection the purpose is shown as stopped, with the date, and no button.
  const objected = html(PurposeCard, {
    choice: choice({
      ...interest,
      canObject: false,
      objectionRefusal: "already_objected",
      grant: { state: "objected", revision: 1, occurredAt: "2026-11-29T12:00:00.000Z" },
    }),
    onobject: async () => {},
  });
  expect(objected).toContain("Stopped: you objected");
  expect(objected).toContain("You objected on");
  expect(objected).not.toContain('data-testid="object"');
});

test("erasing the data of one purpose is offered for optional purposes", () => {
  const offered = html(PurposeCard, {
    choice: choice(),
    onchange: async () => {},
    onerase: async () => {},
  });
  expect(offered).toContain('data-testid="erase-purpose"');
  const required = html(PurposeCard, {
    choice: choice({ purpose: "shop/account", instrument: "contract", optional: false }),
    onerase: async () => {},
  });
  expect(required).not.toContain('data-testid="erase-purpose"');
  // Not offered where the session may not file requests: no handler is passed.
  expect(html(PurposeCard, { choice: choice(), onchange: async () => {} })).not.toContain(
    'data-testid="erase-purpose"',
  );
});
