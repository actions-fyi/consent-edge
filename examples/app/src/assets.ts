/**
 * The scripts the shop's pages load. Each belongs to a declaration of PRIVACY.md. The middleware
 * removes the script tag for a party that is not entitled to it, and blocks the cookie and the
 * storage key if the script runs anyway.
 */

/** `/assets/stats.js`: declared under `analytics` (script, cookie and storage patterns). */
export const STATS_SCRIPT = `(() => {
  if (!/(?:^|; )_stats_id=/.test(document.cookie)) {
    document.cookie = "_stats_id=" + crypto.randomUUID() + "; Path=/; Max-Age=7776000; SameSite=Lax";
  }
  const visits = Number(localStorage.getItem("stats.visits") ?? "0") + 1;
  localStorage.setItem("stats.visits", String(visits));
  document.documentElement.dataset.stats = String(visits);
  void fetch("/api/views", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: location.pathname }),
  });
})();
`;

/** Inline, tied to `preferences` by the `data-consentedge-declaration` attribute. */
export const THEME_SCRIPT = `(() => {
  const apply = (theme) => { document.documentElement.dataset.theme = theme; };
  apply(localStorage.getItem("prefs.theme") ?? "light");
  document.getElementById("theme")?.addEventListener("click", () => {
    const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    localStorage.setItem("prefs.theme", theme);
    document.cookie = "theme=" + theme + "; Path=/; Max-Age=31536000; SameSite=Lax";
    apply(theme);
  });
})();`;

/** Inline, tied to `recommendations`. */
export const SUGGESTIONS_SCRIPT = `(async () => {
  const list = document.getElementById("suggestions");
  const response = await fetch("/api/recommendations?seen=" + encodeURIComponent(location.pathname));
  if (!list || !response.ok) return;
  for (const name of await response.json()) {
    list.append(Object.assign(document.createElement("li"), { textContent: name }));
  }
})();`;
