<script lang="ts">
  /** Policy versions by state. Pending ones wait for the privacy contact. */
  import { POLICY_VERSION_STATES } from "@consentedge/schema";
  import { Tabs } from "bits-ui";
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { date, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { api, router } from "../app.svelte.ts";
  import { tierTone } from "../tones.ts";

  let shown = $state<string>("pending");
  const versions = resource(() => api.policyVersions({ state: shown }));

  let publishing = $state(false);
  let published = $state<number | null>(null);
  let error = $state<unknown>(undefined);

  async function publish(): Promise<void> {
    publishing = true;
    error = undefined;
    try {
      published = (await api.publish()).length;
      await versions.reload();
    } catch (caught) {
      error = caught;
    } finally {
      publishing = false;
    }
  }
</script>

<PageHead title={t("policy.title")} lead={t("policy.lead")}>
  {#snippet actions()}
    <button type="button" class="button" disabled={publishing} onclick={() => void publish()}
      >{t("policy.publish_due")}</button
    >
  {/snippet}
</PageHead>

{#if error !== undefined}<Problem {error} />{/if}
{#if published !== null}
  <p class="notice ok" role="status">{t("policy.published_count", { count: published })}</p>
{/if}

<Tabs.Root
  bind:value={
    () => shown,
    (next) => {
      shown = next;
      void versions.reload();
    }
  }
>
  <Tabs.List class="tabs-list" aria-label={t("policy.states")}>
    {#each POLICY_VERSION_STATES as name (name)}
      <Tabs.Trigger class="tab" value={name}>{label("policy.state", name)}</Tabs.Trigger>
    {/each}
  </Tabs.List>
</Tabs.Root>

<Loaded from={versions}>
  {#snippet children(rows)}
    {#if rows.length === 0}
      <p class="card muted">{t("policy.none")}</p>
    {:else}
      <div class="card flush scroll-x">
        <table>
          <thead>
            <tr>
              <th scope="col">{t("policy.document")}</th>
              <th scope="col">{t("policy.app")}</th>
              <th scope="col">{t("policy.variant")}</th>
              <th scope="col">{t("policy.tier")}</th>
              <th scope="col">{t("policy.effective")}</th>
              <th scope="col">{t("policy.created")}</th>
            </tr>
          </thead>
          <tbody>
            {#each rows as row (row.id)}
              <tr>
                <th scope="row">
                  <a href={router.href(`/policy/${encodeURIComponent(row.id)}`)}
                    >{label("document", row.version.document)}</a
                  >
                </th>
                <td><code>{row.app}</code></td>
                <td>{row.version.locale} · {row.version.region}</td>
                <td><span class={["badge", tierTone(row.tier)]}>{label("tier", row.tier)}</span></td>
                <td class="nowrap">{date(row.version.effectiveAt)}</td>
                <td class="nowrap">{date(row.createdAt)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/snippet}
</Loaded>
