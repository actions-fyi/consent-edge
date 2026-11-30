/**
 * The frame of the middleware's own pages, and their response headers. A page asks nobody but
 * the site itself for anything: its Content-Security-Policy allows only the inline style and
 * script the middleware wrote, by nonce.
 */
import { escapeHtml } from "./markdown.ts";
import { STYLES } from "./styles.ts";

/** A nonce for one response: 128 random bits in base64. */
export function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}

/** The parts of a page. `body` and `scripts` are HTML the caller built with escaped values. */
export interface PageParts {
  /** `en` or `de`, or the policy's locale. */
  lang: string;
  title: string;
  body: string;
  /** Inline scripts, as source text. */
  scripts?: string[];
  /** JSON for the scripts, readable from the element with the ID `consentedge-data`. */
  data?: unknown;
  status?: number;
  headers?: [name: string, value: string][];
}

/** JSON that is safe inside a script element. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/[\u2028\u2029]/g, "");
}

/** Builds the response of one of the middleware's own pages. It is never cached or indexed. */
export function pageResponse(parts: PageParts): Response {
  const nonce = newNonce();
  const data =
    parts.data === undefined
      ? ""
      : `<script nonce="${nonce}" type="application/json" id="consentedge-data">${scriptJson(parts.data)}</script>`;
  const scripts = (parts.scripts ?? [])
    .map(
      (source) =>
        `<script nonce="${nonce}">${source.replace(/<\/script/gi, "<\\/script")}</script>`,
    )
    .join("");
  const html = `<!doctype html>
<html lang="${escapeHtml(parts.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(parts.title)}</title>
<style nonce="${nonce}">${STYLES}</style>
</head>
<body>
${parts.body}
${data}${scripts}
</body>
</html>
`;
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": [
      "default-src 'none'",
      `style-src 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
      "connect-src 'self'",
      "form-action 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
  });
  for (const [name, value] of parts.headers ?? []) headers.append(name, value);
  return new Response(html, { status: parts.status ?? 200, headers });
}
