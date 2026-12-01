/**
 * What the middleware does to an HTML page of the app (protocol §12, "Scripts and hosts"):
 * removes the script tags no declaration the party is entitled to permits, puts the nonce of the
 * Content-Security-Policy on the ones it keeps, injects the page script first, and adds the
 * permanent links to the policy and the privacy portal.
 */
import {
  GATE_WELL_KNOWN,
  normalizeHost,
  SCRIPT_DECLARATION_ATTRIBUTE,
  scriptDecision,
  scriptSource,
  type DeclarationId,
  type DeclarationSnapshot,
  type Enforcement,
} from "@consentedge/schema";
import { escapeHtml } from "./pages/markdown.ts";

/** The configuration of the page script; see page/gate.ts. */
export interface PageScriptConfig {
  a: [string[], string[]];
  x: [string[], string[]];
  r: string;
  p: string;
  /** The path of the page: its report is decided for this path, and so for its zones. */
  l: string;
}

/** A script tag the middleware removed. */
export interface RemovedScript {
  decision: Enforcement;
  /** The path of the script's URL; absent for an inline script. */
  path?: string;
  /** The script's host; absent for the page's own origin and for an inline script. */
  host?: string;
}

/** What {@link rewriteHtml} needs. */
export interface HtmlInput {
  /** The URL of the page as the browser knows it. */
  pageUrl: string;
  declarations: readonly DeclarationSnapshot[];
  /** The declarations the party is entitled to on the page's path. */
  entitled: readonly DeclarationId[];
  /** The declarations it is entitled to with zones left aside (`entitledAnywhere`). */
  elsewhere: readonly DeclarationId[];
  nonce: string;
  script: PageScriptConfig;
  /** HTML appended to the body: the permanent links. */
  links: string;
  /** HTML put first in the body: the warning of a page that needs a permission not offered. */
  warning: string | null;
  /** Called for every script tag that is removed. */
  onRemoved(script: RemovedScript): void;
}

/** The tag that loads the page script, with its configuration. */
export function pageScriptTag(config: PageScriptConfig, nonce: string): string {
  return `<script nonce="${escapeHtml(nonce)}" src="${GATE_WELL_KNOWN.script}" data-consentedge="${escapeHtml(JSON.stringify(config))}"></script>`;
}

/** Rewrites an HTML response as it streams. Nothing the middleware inserts is looked at again. */
export function rewriteHtml(response: Response, input: HtmlInput): Response {
  const tag = pageScriptTag(input.script, input.nonce);
  let injected = false;
  return new HTMLRewriter()
    .on("script", {
      element(element) {
        const src = element.getAttribute("src") ?? undefined;
        const declaration = element.getAttribute(SCRIPT_DECLARATION_ATTRIBUTE) ?? undefined;
        const decision = scriptDecision(
          { src, declaration },
          input.pageUrl,
          input.declarations,
          input.entitled,
          input.elsewhere,
        );
        if (decision.decision === "allowed" || decision.decision === "own") {
          element.setAttribute("nonce", input.nonce);
          return;
        }
        const source = src === undefined ? undefined : scriptSource(src, input.pageUrl);
        const host = source?.host ? normalizeHost(source.host) : undefined;
        input.onRemoved({
          decision,
          ...(source ? { path: source.path } : {}),
          ...(host === undefined ? {} : { host }),
        });
        element.remove();
      },
    })
    .on("head", {
      element(element) {
        if (injected) return;
        injected = true;
        // First in the head: it must run before every script of the page.
        element.prepend(tag, { html: true });
      },
    })
    .on("body", {
      element(element) {
        if (!injected) {
          injected = true;
          element.prepend(tag, { html: true });
        }
        if (input.warning !== null) element.prepend(input.warning, { html: true });
        element.append(input.links, { html: true });
      },
    })
    .transform(response);
}
