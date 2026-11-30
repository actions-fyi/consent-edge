<script lang="ts">
  /** The sites and apps the deployment covers, with the settings of each one's middleware. */
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { label, locale, t } from "../../shared/i18n/locale.svelte.ts";
  import { formatDuration } from "../../shared/lib/duration.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { api, router } from "../app.svelte.ts";

  const apps = resource(() => api.apps());
</script>

<PageHead title={t("apps.title")} lead={t("apps.lead")}>
  {#snippet actions()}
    <a class="button primary" href={router.href("/apps/new")}>{t("apps.new")}</a>
  {/snippet}
</PageHead>

<Loaded from={apps}>
  {#snippet children(list)}
    {#if list.length === 0}
      <p class="card muted">{t("apps.none")}</p>
    {:else}
      <div class="card flush scroll-x">
        <table>
          <thead>
            <tr>
              <th scope="col">{t("apps.id")}</th>
              <th scope="col">{t("apps.gate")}</th>
              <th scope="col">{t("apps.validity")}</th>
              <th scope="col">{t("apps.csp")}</th>
              <th scope="col">{t("apps.rules")}</th>
              <th scope="col"><span class="visually-hidden">{t("table.actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {#each list as app (app.id)}
              <tr>
                <th scope="row"><code>{app.id}</code></th>
                <td class="mono small">{app.gateOrigin ?? t("apps.gate_none")}</td>
                <td>{formatDuration(locale(), app.validity)}</td>
                <td>
                  <span class={["badge", app.cspMode === "enforce" ? "ok" : "warn"]}
                    >{label("csp", app.cspMode)}</span
                  >
                </td>
                <td>
                  {app.regionRules === null
                    ? t("apps.rules_all")
                    : t("apps.rules_count", { count: app.regionRules.length })}
                </td>
                <td>
                  <div class="row">
                    <a
                      href={router.href(`/apps/${encodeURIComponent(app.id)}`)}
                      aria-label={t("apps.edit_named", { app: app.id })}>{t("action.edit")}</a
                    >
                    <a
                      href={router.href(`/policy/${encodeURIComponent(app.id)}`)}
                      aria-label={t("apps.policy_named", { app: app.id })}>{t("apps.policy")}</a
                    >
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/snippet}
</Loaded>
