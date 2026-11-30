/**
 * The page script (protocol §12, "Cookies and storage"). The middleware injects it first into
 * every HTML page of the site. It
 *
 * - refuses writes to `document.cookie` (and `cookieStore`) and to local storage whose name no
 *   declaration the party is entitled to allows, and reports the names;
 * - removes the cookies and local-storage keys that a withdrawal covers.
 *
 * It decides nothing itself: the patterns come from the middleware, and the middleware turns a
 * reported name into a finding. It sends names only, never values.
 */
import { globAny } from "./glob.ts";

/** The configuration the middleware puts on the script tag (`data-consentedge`). */
export interface PageConfig {
  /** Allowed name patterns: cookies, then local-storage keys. */
  a: [string[], string[]];
  /** Patterns of withdrawn declarations: what matches one, and nothing allowed, is removed. */
  x: [string[], string[]];
  /** Where reports go. */
  r: string;
  /** How reports name the page: its route pattern or path. */
  p: string;
}

(() => {
  const script = document.currentScript as HTMLScriptElement | null;
  let config: PageConfig;
  try {
    config = JSON.parse(script?.dataset["consentedge"] ?? "") as PageConfig;
  } catch {
    return;
  }
  const [cookiePatterns, storagePatterns] = config.a;
  const [expireCookies, expireStorage] = config.x;
  const cookieAllowed = (name: string): boolean => globAny(cookiePatterns, name);
  const storageAllowed = (key: string): boolean => globAny(storagePatterns, key);

  // Reports: names only, each once per page, sent together shortly after the first.
  const seen = new Set<string>();
  let cookies: string[] = [];
  let keys: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = (): void => {
    timer = undefined;
    if (cookies.length + keys.length === 0) return;
    const body = JSON.stringify({ p: config.p, c: cookies, s: keys });
    cookies = [];
    keys = [];
    try {
      void fetch(config.r, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        keepalive: true,
        credentials: "same-origin",
      }).catch(() => undefined);
    } catch {
      // Reporting never breaks the page.
    }
  };
  const report = (kind: "c" | "s", name: string): void => {
    const key = kind + name;
    if (seen.has(key) || seen.size > 200 || name.length > 512) return;
    seen.add(key);
    (kind === "c" ? cookies : keys).push(name);
    timer ??= setTimeout(send, 500);
  };
  addEventListener("pagehide", send);

  // Cookies written by scripts.
  const cookieName = (text: string): string => {
    const pair = text.split(";")[0] ?? "";
    const at = pair.indexOf("=");
    return (at === -1 ? "" : pair.slice(0, at)).trim();
  };
  const removes = (text: string): boolean => {
    if (/;\s*max-age\s*=\s*(0|-)/i.test(text)) return true;
    const expires = /;\s*expires\s*=\s*([^;]+)/i.exec(text)?.[1];
    return expires !== undefined && Date.parse(expires) <= Date.now();
  };
  const native = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
  const writeCookie = (text: string): void => native?.set?.call(document, text);
  if (native?.get && native.set) {
    Object.defineProperty(document, "cookie", {
      configurable: true,
      enumerable: true,
      get: () => native.get?.call(document) as string,
      set: (text: string) => {
        const value = String(text);
        const name = cookieName(value);
        // Removing a cookie is always allowed.
        if (cookieAllowed(name) || removes(value)) writeCookie(value);
        else report("c", name);
      },
    });
  }
  const store = (globalThis as { cookieStore?: { set: (...args: unknown[]) => Promise<void> } })
    .cookieStore;
  if (store && typeof store.set === "function") {
    const set = store.set.bind(store);
    store.set = (...args: unknown[]): Promise<void> => {
      const first = args[0];
      const name = String(
        typeof first === "object" && first !== null ? (first as { name?: unknown }).name : first,
      );
      if (cookieAllowed(name)) return set(...args);
      report("c", name);
      return Promise.resolve();
    };
  }

  // Local storage written by scripts: through setItem, and through property assignment.
  let local: Storage | undefined;
  try {
    local = window.localStorage;
  } catch {
    local = undefined;
  }
  if (local) {
    const target = local;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, key: string, value: string): void {
      const name = String(key);
      if (this !== target || storageAllowed(name)) setItem.call(this, name, value);
      else report("s", name);
    };
    try {
      const proxy = new Proxy(target, {
        get(storage, property) {
          const value = Reflect.get(storage, property) as unknown;
          return typeof value === "function"
            ? (value as (...args: unknown[]) => unknown).bind(storage)
            : value;
        },
        set(storage, property, value) {
          const name = String(property);
          if (storageAllowed(name)) setItem.call(storage, name, String(value));
          else report("s", name);
          return true;
        },
      });
      Object.defineProperty(window, "localStorage", { configurable: true, get: () => proxy });
    } catch {
      // Where the property cannot be replaced, setItem is still intercepted.
    }

    // What a withdrawal covers is removed (protocol §12, "Withdrawal").
    try {
      for (const key of Object.keys(target)) {
        if (globAny(expireStorage, key) && !storageAllowed(key)) target.removeItem(key);
      }
    } catch {
      // Storage may be unavailable.
    }
  }
  if (expireCookies.length > 0 && native?.get) {
    const host = location.hostname.split(".");
    const domains = [""];
    for (let index = 0; index < host.length - 1; index += 1) {
      domains.push(`; Domain=${host.slice(index).join(".")}`);
    }
    const segments = location.pathname.split("/");
    const paths = ["/"];
    for (let index = 2; index <= segments.length; index += 1) {
      paths.push(segments.slice(0, index).join("/") || "/");
    }
    for (const part of (native.get.call(document) as string).split(";")) {
      const name = cookieName(part);
      if (name === "" || !globAny(expireCookies, name) || cookieAllowed(name)) continue;
      for (const domain of domains) {
        for (const path of paths) writeCookie(`${name}=; Max-Age=0; Path=${path}${domain}`);
      }
    }
  }
})();
