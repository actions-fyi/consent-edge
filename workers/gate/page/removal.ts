/**
 * Whether a string written to `document.cookie` removes its cookie: the rule of protocol §12
 * ("Removing a cookie"), written without dependencies so that the page script stays small.
 * `test/units.test.ts` holds it to `removesCookie` of the schema package.
 */

/** True when the last `Max-Age` is an integer of zero or less, or else the last `Expires` has passed. */
export function removes(value: string, now: number): boolean {
  let maxAge: number | undefined;
  let expires: number | undefined;
  for (const attribute of value.split(";").slice(1)) {
    const at = attribute.indexOf("=");
    if (at === -1) continue;
    const key = attribute.slice(0, at).trim().toLowerCase();
    const text = attribute.slice(at + 1).trim();
    if (key === "max-age" && /^-?[0-9]+$/.test(text)) maxAge = Number(text);
    if (key === "expires") {
      const time = Date.parse(text);
      expires = Number.isNaN(time) ? undefined : time;
    }
  }
  if (maxAge !== undefined) return maxAge <= 0;
  return expires !== undefined && expires <= now;
}
