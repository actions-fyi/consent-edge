/**
 * Tokens handed over in the URL fragment. A fragment is not sent to any server, is not part of
 * the `Referer`, and is removed from the address bar and the history entry as soon as it is read.
 * The token then lives in memory only: no cookie, no storage.
 */

/** The parameters of a URL fragment such as `#token=abc&lang=de`. */
export function fragmentParams(hash: string): URLSearchParams {
  return new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
}

/** True for text that has the shape of a JWT. Nothing else is taken from a fragment. */
export function looksLikeJwt(value: string): boolean {
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
}

/** The part of the browser the fragment is read from and cleared in. */
export interface FragmentHost {
  location: Pick<Location, "hash" | "pathname" | "search">;
  history: Pick<History, "replaceState" | "state">;
}

/**
 * Reads the token named `name` from the fragment and removes the whole fragment from the address
 * bar. Returns null if the fragment carries no such token.
 */
export function takeFragmentToken(name: string, host: FragmentHost): string | null {
  const { location, history } = host;
  if (location.hash === "" || location.hash === "#") return null;
  const value = fragmentParams(location.hash).get(name);
  history.replaceState(history.state, "", `${location.pathname}${location.search}`);
  return value !== null && looksLikeJwt(value) ? value : null;
}
