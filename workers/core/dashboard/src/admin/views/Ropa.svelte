<script lang="ts">
  /** The record of processing activities, generated from the published declarations. */
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { dateTime, label, locale, t } from "../../shared/i18n/locale.svelte.ts";
  import { formatDuration } from "../../shared/lib/duration.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { api } from "../app.svelte.ts";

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
        {#each Object.entries(record.controller) as [name, value] (name)}
          <dt>{label("setup.controller", name)}</dt>
          <dd>{value}</dd>
        {/each}
        <dt>{t("setup.contact.label")}</dt>
        <dd>{record.privacyContact ?? t("ropa.no_contact")}</dd>
        <dt>{t("ropa.generated")}</dt>
        <dd>{dateTime(record.generatedAt)}</dd>
      </dl>
      {#if Object.keys(record.controller).length === 0}
        <p class="small muted">{t("ropa.no_controller")}</p>
      {/if}
    </section>

    {#if record.activities.length === 0}
      <p class="card muted">{t("ropa.none")}</p>
    {:else}
      <div class="card flush scroll-x">
        <table>
          <caption class="visually-hidden">{t("ropa.title")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("purposes.purpose")}</th>
              <th scope="col">{t("purposes.instrument")}</th>
              <th scope="col">{t("ropa.data")}</th>
              <th scope="col">{t("ropa.recipients")}</th>
              <th scope="col">{t("ropa.retention")}</th>
              <th scope="col">{t("ropa.stores")}</th>
              <th scope="col">{t("purposes.enabled")}</th>
            </tr>
          </thead>
          <tbody>
            {#each record.activities as activity (activity.purpose)}
              <tr>
                <th scope="row">
                  <code>{activity.purpose}</code><br />
                  <span class="small muted"
                    >{activity.optional ? t("purposes.optional") : t("purposes.required")} ·
                    {t("purposes.revision")}
                    {activity.revision}</span
                  >
                </th>
                <td>
                  {label("instrument", activity.instrument)}<br />
                  <span class="small muted"
                    >{label("class", activity.class)} · {label("owner", activity.owner)}</span
                  >
                </td>
                <td>
                  <ul class="plain-list small">
                    {#each activity.data as item (item.item)}
                      <li>
                        <code>{item.item}</code>:
                        {item.operations.map((operation) => label("operation", operation)).join(", ")}
                      </li>
                    {/each}
                  </ul>
                </td>
                <td>{activity.recipients.join(", ") || t("ropa.no_recipients")}</td>
                <td
                  >{activity.retention
                    ? formatDuration(locale(), activity.retention)
                    : t("ropa.no_retention")}</td
                >
                <td class="mono small">{activity.stores.join(", ") || "–"}</td>
                <td>{activity.enabled ? t("state.on") : t("state.off")}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/snippet}
</Loaded>
