import { expect, test } from "vitest";
import {
  isSafeHref,
  parseInline,
  parseMarkdown,
  plainText,
  splitTitle,
} from "../src/shared/lib/markdown.ts";

test("headings, paragraphs and lists become blocks", () => {
  const blocks = parseMarkdown(
    "## Newsletter\n\nOnce a month\nwe write to you.\n\n- Page views\n- Clicks\n\n1. First\n2. Second",
  );
  expect(blocks.map((block) => block.type)).toEqual(["heading", "paragraph", "list", "list"]);
  expect(blocks[0]).toEqual({
    type: "heading",
    level: 2,
    children: [{ type: "text", text: "Newsletter" }],
  });
  expect(blocks[1]?.type === "paragraph" && plainText(blocks[1].children)).toBe(
    "Once a month we write to you.",
  );
  expect(blocks[2]?.type === "list" && blocks[2].ordered).toBe(false);
  expect(blocks[2]?.type === "list" && blocks[2].items.map(plainText)).toEqual([
    "Page views",
    "Clicks",
  ]);
  expect(blocks[3]?.type === "list" && blocks[3].ordered).toBe(true);
});

test("inline markup: strong, emphasis, code and links", () => {
  expect(
    parseInline("about **new products** and `contact.email`, see [us](https://a.example/x)"),
  ).toEqual([
    { type: "text", text: "about " },
    { type: "strong", children: [{ type: "text", text: "new products" }] },
    { type: "text", text: " and " },
    { type: "code", text: "contact.email" },
    { type: "text", text: ", see " },
    { type: "link", href: "https://a.example/x", children: [{ type: "text", text: "us" }] },
  ]);
  expect(parseInline("an *important* word")).toContainEqual({
    type: "emphasis",
    children: [{ type: "text", text: "important" }],
  });
});

test("only web and mail addresses become links", () => {
  expect(isSafeHref("https://example.org/a")).toBe(true);
  expect(isSafeHref("mailto:privacy@example.org")).toBe(true);
  expect(isSafeHref("javascript:alert(1)")).toBe(false);
  expect(isSafeHref("data:text/html,x")).toBe(false);
  expect(isSafeHref("/relative")).toBe(false);
  expect(parseInline("[click](javascript:alert(1))")[0]).toEqual({ type: "text", text: "click" });
});

test("images are never loaded: they appear as their description", () => {
  expect(parseInline("![a chart](https://tracker.example/pixel.png)")).toEqual([
    { type: "text", text: "a chart" },
  ]);
});

test("markup in the text stays text", () => {
  const blocks = parseMarkdown('<script>alert(1)</script> and <img src="x">');
  expect(blocks).toEqual([
    {
      type: "paragraph",
      children: [{ type: "text", text: '<script>alert(1)</script> and <img src="x">' }],
    },
  ]);
});

test("a snake_case name is not emphasis", () => {
  expect(parseInline("the item usage.page_views and order_history_id")).toEqual([
    { type: "text", text: "the item usage.page_views and order_history_id" },
  ]);
});

test("a section's title is its leading heading", () => {
  expect(splitTitle(parseMarkdown("## Your account\n\nText."))).toMatchObject({
    title: "Your account",
    body: [{ type: "paragraph" }],
  });
  expect(splitTitle(parseMarkdown("Just text.")).title).toBeNull();
  expect(splitTitle([])).toEqual({ title: null, body: [] });
});
