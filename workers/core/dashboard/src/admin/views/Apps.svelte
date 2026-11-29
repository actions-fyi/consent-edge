<script lang="ts">
  /** The apps the deployment covers. */
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { t } from "../../shared/i18n/locale.svelte.ts";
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
              <th scope="col">{t("apps.jwks")}</th>
              <th scope="col">{t("apps.base")}</th>
              <th scope="col">{t("apps.trust")}</th>
              <th scope="col"><span class="visually-hidden">{t("table.actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {#each list as app (app.id)}
              <tr>
                <th scope="row"><code>{app.id}</code></th>
                <td class="mono small">{app.jwksUrl}</td>
                <td class="mono small">{app.baseUrl ?? t("apps.base_none")}</td>
                <td>
                  {#if app.ciTrust.length === 0}
                    <span class="muted">{t("apps.trust_none")}</span>
                  {:else}
                    <ul class="plain-list small">
                      {#each app.ciTrust as rule (`${rule.repository} ${rule.ref} ${rule.environment ?? ""}`)}
                        <li class="mono">{rule.repository} @ {rule.ref}</li>
                      {/each}
                    </ul>
                  {/if}
                </td>
                <td>
                  <a
                    href={router.href(`/apps/${encodeURIComponent(app.id)}`)}
                    aria-label={t("apps.edit_named", { app: app.id })}>{t("action.edit")}</a
                  >
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/snippet}
</Loaded>
