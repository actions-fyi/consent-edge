<script lang="ts">
  /**
   * The record of processing activities, generated from the declarations of the policy versions
   * in force: one activity per declaration.
   */
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { dateTime, label, locale, t } from "../../shared/i18n/locale.svelte.ts";
  import { formatDuration } from "../../shared/lib/duration.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { api, router } from "../app.svelte.ts";

  const ropa = resource(() => api.ropa());
</script>

<PageHead title={t("ropa.title")} lead={t("ropa.lead")}>
  {#snippet actions()}
    <button type="button" class="button" onclick={() => window.print()}>{t("ropa.print")}</button>
  {/snippet}
</PageHead>

<Loaded from={ropa}>
  {#snippet children(record)}
    <section class="card stack" aria-labelledby="ropa-controller">
      <h2 id="ropa-controller">{t("ropa.controller")}</h2>
      <dl class="facts">
        {#each Object.entries(record.variables) as [name, value] (name)}
          <dt><code>{name}</code></dt>
          <dd>{value}</dd>
        {/each}
        <dt>{t("setup.contact.label")}</dt>
        <dd>{record.privacyContact ?? t("ropa.no_contact")}</dd>
        <dt>{t("ropa.generated")}</dt>
        <dd>{dateTime(record.generatedAt)}</dd>
        <dt>{t("ropa.policies")}</dt>
        <dd>
          {#each record.policies as policy (policy.app)}
            <a href={router.href(`/policy/${encodeURIComponent(policy.app)}/${policy.number}`)}
              >{t("policy.version_of", { number: policy.number, app: policy.app })}</a
            >{" "}
          {:else}
            –
          {/each}
        </dd>
      </dl>
      {#if Object.keys(record.variables).length === 0}
        <p class="small muted">{t("ropa.no_controller")}</p>
      {/if}
    </section>

    {#if record.activities.length === 0}
      <p class="card muted">{t("ropa.none")}</p>
    {:else}
      <div class="card flush scroll-x">
        <table data-testid="ropa">
          <caption class="visually-hidden">{t("ropa.title")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("ropa.activity")}</th>
              <th scope="col">{t("ropa.basis")}</th>
              <th scope="col">{t("ropa.data")}</th>
              <th scope="col">{t("ropa.recipients")}</th>
              <th scope="col">{t("ropa.retention")}</th>
              <th scope="col">{t("ropa.browser")}</th>
            </tr>
          </thead>
          <tbody>
            {#each record.activities as activity (`${activity.app}/${activity.declaration}`)}
              <tr>
                <th scope="row">
                  <code>{activity.app}/{activity.declaration}</code><br />
                  <span class="small muted"
                    >{t("editor.revision_n", { revision: activity.revision })} ·
                    {label("category", activity.category)}</span
                  >
                </th>
                <td>
                  {activity.optional ? t("ropa.optional") : t("ropa.required")}<br />
                  <span class="small muted"
                    >{t("ropa.owner", { owner: label("owner", activity.owner) })}
                    {#if activity.jurisdiction.length > 0}
                      · {activity.jurisdiction.join(", ")}
                    {/if}</span
                  >
                </td>
                <td>
                  <ul class="plain-list small">
                    {#each Object.entries(activity.data) as [item, operations] (item)}
                      <li>
                        <code>{item}</code>:
                        {operations.map((operation) => label("operation", operation)).join(", ")}
                      </li>
                    {:else}
                      <li>–</li>
                    {/each}
                  </ul>
                </td>
                <td class="small">
                  {activity.recipients.join(", ") || t("ropa.no_recipients")}
                  {#if activity.hosts.length + activity.scripts.length > 0}
                    <br /><span class="mono muted"
                      >{[...activity.hosts, ...activity.scripts].join(", ")}</span
                    >
                  {/if}
                </td>
                <td
                  >{activity.retention
                    ? formatDuration(locale(), activity.retention)
                    : t("ropa.no_retention")}</td
                >
                <td class="mono small">
                  {[...activity.cookies, ...activity.storage].join(", ") || "–"}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/snippet}
</Loaded>
