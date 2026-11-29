/**
 * Navigation within one dashboard by the History API. Paths are relative to the dashboard's base
 * (`/admin` or `/user`); the query string (language, region) is kept across views.
 */

/** Matches a path against a pattern such as `/policy/:id`; the parameters, or null. */
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const wanted = pattern.split("/").filter(Boolean);
  const given = path.split("/").filter(Boolean);
  if (wanted.length !== given.length) return null;
  const params: Record<string, string> = {};
  for (const [index, part] of wanted.entries()) {
    const value = given[index] ?? "";
    if (part.startsWith(":")) {
      try {
        params[part.slice(1)] = decodeURIComponent(value);
      } catch {
        return null;
      }
    } else if (part !== value) {
      return null;
    }
  }
  return params;
}

/** The path within the dashboard for a browser path: `/admin/apps/` under `/admin` is `/apps`. */
export function relativePath(base: string, pathname: string): string {
  const rest = pathname.startsWith(base) ? pathname.slice(base.length) : pathname;
  const trimmed = rest.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

/** A dashboard's router. */
export interface Router {
  /** The current path within the dashboard, e.g. `/apps`. */
  readonly path: string;
  /** The URL of a view, for `href`. Keeps the current query string. */
  href(path: string): string;
  /** Goes to a view. */
  navigate(path: string): void;
  /** Handles a click on a link of the dashboard without loading the page again. */
  follow(event: MouseEvent): void;
}

/** Creates the router of the dashboard served under `base`. */
export function createRouter(base: string): Router {
  const state = $state({ path: relativePath(base, window.location.pathname) });

  window.addEventListener("popstate", () => {
    state.path = relativePath(base, window.location.pathname);
  });

  function href(path: string): string {
    return `${base}${path === "/" ? "/" : path}${window.location.search}`;
  }

  function navigate(path: string): void {
    window.history.pushState(null, "", href(path));
    state.path = relativePath(base, window.location.pathname);
    window.scrollTo(0, 0);
  }

  function follow(event: MouseEvent): void {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element | null)?.closest?.("a[href]");
    if (!(link instanceof HTMLAnchorElement)) return;
    if (link.target !== "" || link.hasAttribute("download")) return;
    const url = new URL(link.href);
    if (url.origin !== window.location.origin) return;
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return;
    if (url.pathname.startsWith(`${base}/api/`)) return;
    event.preventDefault();
    navigate(relativePath(base, url.pathname));
  }

  return {
    get path() {
      return state.path;
    },
    href,
    navigate,
    follow,
  };
}
