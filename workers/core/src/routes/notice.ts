/**
 * The public notice page (legal rule N5: "a notice page and an objection path for people whose
 * public data is processed but who are not users"; N1: every site has a privacy notice).
 *
 * Anybody can read the privacy notice in force: no sign-in, no script, nothing recorded. The page
 * is assembled from the stored sections of the published version, like every other view of it.
 * Somebody who is not a user has no subject ID, so their objection cannot be an event; the page
 * names where to send it, from the deployment's variables.
 */
import { AppSlugSchema, LocaleSchema, NOTICE_DOCUMENT, RegionSchema } from "@consentedge/schema";
import { Hono } from "hono";
import * as v from "valibot";
import {
  parseMarkdown,
  type Block,
  type Inline,
} from "../../dashboard/src/shared/lib/markdown.ts";
import type { CoreEnv } from "../env.ts";
import { withStore } from "../http/context.ts";
import { HttpProblem } from "../http/problem.ts";
import { parseInput } from "../http/validate.ts";
import { loadSettings } from "../policy/settings.ts";
import { currentVersions, versionSections } from "../user/versions.ts";

/** Where the public notice of an app is served: `/notice/<app>`. */
export const NOTICE_PATH = "/notice";

/**
 * The deployment variables that name where a person who is not a user sends an objection or a
 * question, in order of preference.
 */
export const CONTACT_VARIABLES = ["privacy.contact", "controller.email"] as const;

const VariantSchema = v.object({
  locale: v.exactOptional(LocaleSchema),
  region: v.exactOptional(RegionSchema),
});

const WORDS: Readonly<Record<string, { title: string; inForce: string; object: string }>> = {
  en: {
    title: "Privacy notice",
    inForce: "In force since",
    object: "To object to this processing, or to ask about your data, write to",
  },
  de: {
    title: "Datenschutzhinweise",
    inForce: "Gültig seit",
    object: "Widerspruch gegen diese Verarbeitung und Fragen zu Ihren Daten richten Sie an",
  },
};

/** Text as HTML text: nothing in it is markup. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function inline(parts: readonly Inline[]): string {
  return parts
    .map((part) => {
      switch (part.type) {
        case "text":
          return escapeHtml(part.text);
        case "code":
          return `<code>${escapeHtml(part.text)}</code>`;
        case "strong":
          return `<strong>${inline(part.children)}</strong>`;
        case "emphasis":
          return `<em>${inline(part.children)}</em>`;
        case "link":
          // The parser lets only web and mail addresses through.
          return `<a href="${escapeHtml(part.href)}" rel="noopener noreferrer">${inline(part.children)}</a>`;
      }
    })
    .join("");
}

/** Section text as HTML. Headings start one level down: the page has the first. */
export function renderBlocks(blocks: readonly Block[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case "heading": {
          const level = Math.min(6, block.level + 1);
          return `<h${level}>${inline(block.children)}</h${level}>`;
        }
        case "paragraph":
          return `<p>${inline(block.children)}</p>`;
        case "list": {
          const tag = block.ordered ? "ol" : "ul";
          return `<${tag}>${block.items.map((item) => `<li>${inline(item)}</li>`).join("")}</${tag}>`;
        }
      }
    })
    .join("\n");
}

/** The content security policy of the page: it loads and runs nothing. */
export const NOTICE_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** `GET /notice/:app`: the app's published privacy notice, for anybody. */
export function noticeRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.get(`${NOTICE_PATH}/:app`, withStore(), async (c) => {
    const app = parseInput(AppSlugSchema, c.req.param("app"), "app");
    const variant = parseInput(VariantSchema, c.req.query(), "query");
    const { store } = c.var;
    const settings = await loadSettings(store);
    const published = await store.listPolicyVersions(app, {
      document: NOTICE_DOCUMENT,
      state: "published",
    });
    const row = currentVersions(published, variant, settings).get(NOTICE_DOCUMENT);
    // An unknown app and an app without a published notice look the same from outside.
    if (!row) throw new HttpProblem("not_found", { detail: "No published privacy notice." });
    const sections = await versionSections(store, row);
    const words = WORDS[row.version.locale.slice(0, 2).toLowerCase()] ?? WORDS["en"];
    const contact = CONTACT_VARIABLES.map((name) => settings.variables[name]).find(
      (value) => typeof value === "string" && value.trim() !== "",
    );
    const body = [
      "<!doctype html>",
      `<html lang="${escapeHtml(row.version.locale)}">`,
      '<head><meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      `<title>${escapeHtml(words?.title ?? "")}</title></head>`,
      "<body><main>",
      `<h1>${escapeHtml(words?.title ?? "")}</h1>`,
      `<p><small>${escapeHtml(words?.inForce ?? "")} <time datetime="${escapeHtml(row.version.effectiveAt)}">${escapeHtml(row.version.effectiveAt.slice(0, 10))}</time></small></p>`,
      ...sections.map(
        (section) => `<section>\n${renderBlocks(parseMarkdown(section.text))}\n</section>`,
      ),
      contact === undefined
        ? ""
        : `<footer><p>${escapeHtml(words?.object ?? "")} ${escapeHtml(contact)}.</p></footer>`,
      "</main></body></html>",
    ].join("\n");
    return c.body(body, 200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": NOTICE_CSP,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      // Published text changes only when a version is published.
      "cache-control": "public, max-age=300",
      "content-language": row.version.locale,
    });
  });

  return routes;
}
