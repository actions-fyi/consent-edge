<script lang="ts">
  /** The subject's own records: every consent, withdrawal, acceptance, notice and request. */
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { dateTime, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import type { UserApi } from "../api.ts";
  import { eventDetail } from "../../shared/lib/event-view.ts";

  let { api }: { api: UserApi } = $props();

  const records = resource(async () =>
    (await api.records()).toSorted((a, b) => b.occurredAt.localeCompare(a.occurredAt)),
  );
</script>

<PageHead title={t("user.history.title")} lead={t("user.history.lead")} />

<Loaded from={records}>
  {#snippet children(events)}
    {#if events.length === 0}
      <p class="card muted">{t("user.history.none")}</p>
    {:else}
      <div class="card flush scroll-x">
        <table>
          <thead>
            <tr>
              <th scope="col">{t("records.occurred")}</th>
              <th scope="col">{t("user.history.what")}</th>
              <th scope="col">{t("records.about")}</th>
            </tr>
          </thead>
          <tbody>
            {#each events as event (event.id)}
              <tr>
                <td class="nowrap">{dateTime(event.occurredAt)}</td>
                <td>{label("event", event.type)}</td>
                <td class="mono small">{eventDetail(event)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/snippet}
</Loaded>
