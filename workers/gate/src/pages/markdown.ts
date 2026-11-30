/**
 * Markdown to HTML for policy text. The text is untrusted (protocol §4): everything is escaped,
 * raw HTML is shown as text, and links keep only `http:`, `https:`, `mailto:` and site-relative
 * targets. It covers what a policy uses: headings, paragraphs, lists, quotes, code, rules,
 * emphasis and links. Tables and nested lists are not rendered as such.
 */

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escapes a string for HTML text and attribute values. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);
}

// oxlint-disable-next-line no-control-regex
const SAFE_URL = /^(?:https?:\/\/|mailto:|\/(?!\/)|#)[^\u0000- "<>\\]*$/i;

const INLINE =
  /\\([\\`*_{}[\]()#+\-.!<>|~])|`([^`\n]+)`|\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"\n]*")?\)|<((?:https?:\/\/|mailto:)[^\s<>]+)>|\*\*([^\n]+?)\*\*|__([^\n]+?)__|\*([^*\n]+?)\*|(?<![A-Za-z0-9])_([^_\n]+?)_(?![A-Za-z0-9])/g;

function inline(text: string, depth = 0): string {
  if (depth > 4) return escapeHtml(text);
  let html = "";
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    html += escapeHtml(text.slice(at, match.index));
    at = match.index + match[0].length;
    const [whole, escaped, code, label, target, auto, strong, strong2, em, em2] = match;
    if (escaped !== undefined) html += escapeHtml(escaped);
    else if (code !== undefined) html += `<code>${escapeHtml(code)}</code>`;
    else if (label !== undefined && target !== undefined) {
      html += SAFE_URL.test(target)
        ? `<a href="${escapeHtml(target)}" rel="noopener noreferrer">${inline(label, depth + 1)}</a>`
        : inline(label, depth + 1);
    } else if (auto !== undefined) {
      html += `<a href="${escapeHtml(auto)}" rel="noopener noreferrer">${escapeHtml(auto.replace(/^mailto:/, ""))}</a>`;
    } else if (strong !== undefined || strong2 !== undefined) {
      html += `<strong>${inline(strong ?? strong2 ?? "", depth + 1)}</strong>`;
    } else if (em !== undefined || em2 !== undefined) {
      html += `<em>${inline(em ?? em2 ?? "", depth + 1)}</em>`;
    } else html += escapeHtml(whole);
  }
  return html + escapeHtml(text.slice(at));
}

const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const ITEM = /^[ \t]*(?:([-*+])|(\d{1,9})[.)])[ \t]+(.*)$/;
const RULE = /^[ \t]*(?:\*{3,}|-{3,}|_{3,})[ \t]*$/;
const FENCE = /^[ \t]*(```|~~~)/;

/** Options of {@link renderMarkdown}. */
export interface MarkdownOptions {
  /** Added to every heading level, so a policy's `#` can sit under the page's own headings. */
  headingOffset?: number;
}

/** Renders Markdown as HTML. The result contains only tags this function wrote. */
export function renderMarkdown(source: string, options: MarkdownOptions = {}): string {
  const offset = options.headingOffset ?? 0;
  const lines = source.split("\n");
  const out: string[] = [];
  let paragraph: string[] = [];
  const flush = (): void => {
    if (paragraph.length > 0) out.push(`<p>${inline(paragraph.join("\n"))}</p>`);
    paragraph = [];
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      for (index += 1; index < lines.length; index += 1) {
        const next = lines[index] ?? "";
        if (next.trimStart().startsWith(fence[1] ?? "```")) break;
        code.push(next);
      }
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    if (line.trimStart().startsWith("<!--")) {
      // A comment shows nothing, as in any Markdown renderer.
      flush();
      while (index < lines.length && !(lines[index] ?? "").includes("-->")) index += 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      const level = Math.min(6, (heading[1]?.length ?? 1) + offset);
      out.push(`<h${level}>${inline(heading[2] ?? "")}</h${level}>`);
      continue;
    }
    if (RULE.test(line)) {
      flush();
      out.push("<hr>");
      continue;
    }
    if (line.startsWith(">")) {
      flush();
      const quoted: string[] = [];
      for (; index < lines.length && (lines[index] ?? "").startsWith(">"); index += 1) {
        quoted.push((lines[index] ?? "").replace(/^>[ \t]?/, ""));
      }
      index -= 1;
      out.push(`<blockquote>${renderMarkdown(quoted.join("\n"), options)}</blockquote>`);
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      flush();
      const ordered = item[2] !== undefined;
      const items: string[] = [];
      for (; index < lines.length; index += 1) {
        const next = lines[index] ?? "";
        const nextItem = ITEM.exec(next);
        if (nextItem && (nextItem[2] !== undefined) === ordered) items.push(nextItem[3] ?? "");
        else if (/^[ \t]+\S/.test(next) && items.length > 0) {
          items[items.length - 1] += `\n${next.trim()}`;
        } else break;
      }
      index -= 1;
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map((text) => `<li>${inline(text)}</li>`).join("")}</${tag}>`);
      continue;
    }
    paragraph.push(line.trim());
  }
  flush();
  return out.join("\n");
}

/** The text of the first heading of a Markdown text, without markup; `undefined` if it has none. */
export function firstHeading(source: string): string | undefined {
  for (const line of source.split("\n")) {
    const heading = HEADING.exec(line);
    if (heading?.[2]) {
      return heading[2]
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/[*_`]/g, "")
        .trim();
    }
  }
  return undefined;
}
