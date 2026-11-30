<script lang="ts">
  /**
   * Policy versions: what waits for the privacy contact, across sites, and every version of one
   * site. Nothing is ever discarded, so the list of a site is its whole history.
   */
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { date, dateTime, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import type { PolicyVersionSummary } from "../api.ts";
  import { api, router } from "../app.svelte.ts";
  import { siteKind } from "../findings.ts";
  import { stateTone, tierTone } from "../tones.ts";

  /** The site whose versions are listed; null for none chosen. */
  let { app }: { app: string | null } = $props();

  const pending = resource(() => api.pendingVersions());
  const apps = resource(() => api.apps());
  // The view is created anew for each site, so the first value is the only one.
  // svelte-ignore state_referenced_locally
  const versions = resource(
    (): Promise<PolicyVersionSummary[]> => (app === null ? Promise.resolve([]) : api.versions(app)),
  );

  const link = (row: PolicyVersionSummary): string =>
    router.href(`/policy/${encodeURIComponent(row.version.app)}/${row.version.number}`);
</script>

<PageHead title={t("policy.title")} lead={t("policy.lead")} />

<section class="stack" aria-labelledby="policy-pending">
  <h2 id="policy-pending">{t("policy.pending_title")}</h2>
  <Loaded from={pending}>
    {#snippet children(rows)}
      {#if rows.length === 0}
        <p class="card muted">{t("policy.pending_none")}</p>
      {:else}
        <div class="card flush scroll-x">
          <table data-testid="pending-versions">
            <thead>
              <tr>
                <th scope="col">{t("policy.version")}</th>
                <th scope="col">{t("policy.source")}</th>
                <th scope="col">{t("policy.tier")}</th>
                <th scope="col">{t("policy.changes_short")}</th>
                <th scope="col">{t("policy.created")}</th>
              </tr>
            </thead>
            <tbody>
              {#each rows as row (`${row.version.app}/${row.version.number}`)}
                <tr>
                  <th scope="row">
                    <a href={link(row)}
                      >{t("policy.version_of", {
                        number: row.version.number,
                        app: row.version.app,
                      })}</a
                    >
                  </th>
                  <td>{label("policy.source", row.version.source)}</td>
                  <td>
                    <span class={["badge", tierTone(row.version.tier)]}
                      >{label("tier", row.version.tier)}</span
                    >
                  </td>
                  <td>
                    {t("policy.reason_count", { count: row.comparison.reasons.length })}
                    {#if row.comparison.errors.length > 0}
                      <span class="badge danger"
                        >{t("policy.error_count", { count: row.comparison.errors.length })}</span
                      >
                    {/if}
                  </td>
                  <td class="nowrap">{dateTime(row.version.createdAt)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    {/snippet}
  </Loaded>
</section>

<section class="stack" aria-labelledby="policy-site">
  <div class="row between">
    <h2 id="policy-site">{t("policy.site_title")}</h2>
    {#if app !== null && versions.value && siteKind(versions.value) !== "served"}
      <a class="button" href={router.href(`/policy/${encodeURIComponent(app)}/edit`)}
        >{t("apps.policy_write")}</a
      >
    {/if}
  </div>
  <div class="field narrow">
    <label for="policy-app">{t("policy.app")}</label>
    <select
      id="policy-app"
      value={app ?? ""}
      onchange={(event) => {
        const next = event.currentTarget.value;
        router.navigate(next === "" ? "/policy" : `/policy/${encodeURIComponent(next)}`);
      }}
    >
      <option value="">{t("form.choose")}</option>
      {#each apps.value ?? [] as entry (entry.id)}
        <option value={entry.id}>{entry.id}</option>
      {/each}
    </select>
  </div>
  {#if app !== null}
    <Loaded from={versions}>
      {#snippet children(rows)}
        {#if rows.length === 0}
          <p class="card muted">{t("policy.none")}</p>
        {:else}
          {#if siteKind(rows) === "served"}
            <p class="notice" role="note">{t("policy.served_note")}</p>
          {/if}
          <div class="card flush scroll-x">
            <table data-testid="site-versions">
              <thead>
                <tr>
                  <th scope="col">{t("policy.version")}</th>
                  <th scope="col">{t("policy.state")}</th>
                  <th scope="col">{t("policy.source")}</th>
                  <th scope="col">{t("policy.tier")}</th>
                  <th scope="col">{t("policy.created")}</th>
                  <th scope="col">{t("policy.in_force_since")}</th>
                </tr>
              </thead>
              <tbody>
                {#each rows as row (row.version.number)}
                  <tr>
                    <th scope="row">
                      <a href={link(row)}
                        >{t("policy.version_n", { number: row.version.number })}</a
                      >
                    </th>
                    <td>
                      <span class={["badge", stateTone(row.version.state)]}
                        >{label("policy.state", row.version.state)}</span
                      >
                    </td>
                    <td>{label("policy.source", row.version.source)}</td>
                    <td>
                      <span class={["badge", tierTone(row.version.tier)]}
                        >{label("tier", row.version.tier)}</span
                      >
                    </td>
                    <td class="nowrap">{date(row.version.createdAt)}</td>
                    <td class="nowrap">{date(row.inForceAt)}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {/snippet}
    </Loaded>
  {/if}
</section>
