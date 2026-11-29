/**
 * A small reader for the Markdown that section texts are written in. It produces a tree, never
 * HTML: the views render the tree as elements, so no text of a section can become markup. Images
 * are not loaded (the dashboards make no third-party requests); they appear as their description.
 */

/** A piece of running text. */
export type Inline =
  | { type: "text"; text: string }
  | { type: "strong" | "emphasis"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; children: Inline[] };

/** A block of a section. */
export type Block =
  | { type: "heading"; level: number; children: Inline[] }
  | { type: "paragraph"; children: Inline[] }
  | { type: "list"; ordered: boolean; items: Inline[][] };

/** True for a link target the views may point to: web and mail addresses, nothing else. */
export function isSafeHref(href: string): boolean {
  return /^(https?:\/\/|mailto:)[^\s]+$/i.test(href);
}

const INLINE =
  /(`[^`]+`)|(!?\[[^\]]*\]\([^)\s]+\))|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\s][^*]*\*|\b_[^_\s][^_]*_\b)/;

/** Reads the inline markup of one line or paragraph. */
export function parseInline(text: string): Inline[] {
  const result: Inline[] = [];
  let rest = text;
  while (rest !== "") {
    const match = INLINE.exec(rest);
    if (!match) {
      result.push({ type: "text", text: rest });
      break;
    }
    if (match.index > 0) result.push({ type: "text", text: rest.slice(0, match.index) });
    const [found, code, link, strong, emphasis] = match;
    if (code !== undefined) {
      result.push({ type: "code", text: code.slice(1, -1) });
    } else if (link !== undefined) {
      const parts = /^!?\[([^\]]*)\]\(([^)\s]+)\)$/.exec(link);
      const label = parts?.[1] ?? "";
      const href = parts?.[2] ?? "";
      if (link.startsWith("!") || !isSafeHref(href)) result.push({ type: "text", text: label });
      else result.push({ type: "link", href, children: parseInline(label) });
    } else if (strong !== undefined) {
      result.push({ type: "strong", children: parseInline(strong.slice(2, -2)) });
    } else if (emphasis !== undefined) {
      result.push({ type: "emphasis", children: parseInline(emphasis.slice(1, -1)) });
    }
    rest = rest.slice(match.index + found.length);
  }
  return result;
}

/** Reads a section text into blocks: headings, lists and paragraphs. */
export function parseMarkdown(text: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = (): void => {
    if (paragraph.length > 0) {
      blocks.push({ type: "paragraph", children: parseInline(paragraph.join(" ")) });
      paragraph = [];
    }
  };
  for (const raw of text.replaceAll("\r\n", "\n").split("\n")) {
    const line = raw.trim();
    const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    const item = /^(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/.exec(line);
    if (line === "") {
      flush();
    } else if (heading) {
      flush();
      blocks.push({
        type: "heading",
        level: (heading[1] ?? "#").length,
        children: parseInline(heading[2] ?? ""),
      });
    } else if (item) {
      flush();
      const ordered = item[2] !== undefined;
      const last = blocks.at(-1);
      const children = parseInline(item[3] ?? "");
      if (last?.type === "list" && last.ordered === ordered) last.items.push(children);
      else blocks.push({ type: "list", ordered, items: [children] });
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}

/** The text of blocks without markup, e.g. for a heading taken from a section's first line. */
export function plainText(inline: readonly Inline[]): string {
  return inline.map((part) => ("text" in part ? part.text : plainText(part.children))).join("");
}

/**
 * A section's title and the rest of it: the title is its first block if that is a heading.
 * Sections without a heading have no title.
 */
export function splitTitle(blocks: readonly Block[]): { title: string | null; body: Block[] } {
  const [first, ...rest] = blocks;
  if (first?.type === "heading") return { title: plainText(first.children), body: rest };
  return { title: null, body: [...blocks] };
}
