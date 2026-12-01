/**
 * The one spelling of a request path (protocol §13): what route patterns and zone patterns are
 * matched against.
 */

/** The characters a path segment keeps as they are: the alphabet of a route pattern's literal text. */
const SEGMENT_LITERAL = /^[A-Za-z0-9._~!$&'()+,;=@-]$/;

function escapeByte(byte: number): string {
  return `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
}

/**
 * The one spelling of a request path (protocol §13): what the middleware matches against the
 * route map and what it forwards to the app, so that both sides read the same path.
 *
 * - The path is taken up to `?` or `#` and must start with `/`.
 * - In every segment a percent escape of a character that route patterns write as literal text
 *   (letters, digits and `. _ ~ ! $ & ' ( ) + , ; = @ -`) is replaced by the character. Every other
 *   escape stays an escape, with upper-case hex digits. So `%2F` and `%25` never become `/` or
 *   `%`, and a segment is never split or decoded twice.
 * - A character outside that alphabet that is not escaped is escaped.
 *
 * Returns `undefined` for a path that does not decode: a `%` that is not followed by two hex
 * digits. The middleware refuses such a request.
 */
export function normalizeRequestPath(path: string): string | undefined {
  const cut = path.search(/[?#]/);
  const plain = cut === -1 ? path : path.slice(0, cut);
  if (!plain.startsWith("/")) return undefined;
  const encoder = new TextEncoder();
  const out: string[] = [];
  for (const segment of plain.slice(1).split("/")) {
    let text = "";
    for (let index = 0; index < segment.length;) {
      const char = segment[index] as string;
      if (char === "%") {
        const hex = segment.slice(index + 1, index + 3);
        if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return undefined;
        const decoded = String.fromCharCode(Number.parseInt(hex, 16));
        text += SEGMENT_LITERAL.test(decoded) ? decoded : `%${hex.toUpperCase()}`;
        index += 3;
        continue;
      }
      const point = String.fromCodePoint(segment.codePointAt(index) as number);
      text += SEGMENT_LITERAL.test(point)
        ? point
        : [...encoder.encode(point)].map(escapeByte).join("");
      index += point.length;
    }
    out.push(text);
  }
  return `/${out.join("/")}`;
}
