<script lang="ts">
  /** The purposes of the published manifests, and which of them the deployment has enabled. */
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import Toggle from "../../shared/components/Toggle.svelte";
  import { label, t } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { api } from "../app.svelte.ts";

  const purposes = resource(() => api.purposes());
  let error = $state<unknown>(undefined);

  async function change(purpose: string, enabled: boolean): Promise<void> {
    error = undefined;
    try {
      await api.setPurpose(purpose, enabled);
      await purposes.reload();
    } catch (caught) {
      error = caught;
    }
  }
</script>

<PageHead title={t("purposes.title")} lead={t("purposes.lead")} />

{#if error !== undefined}<Problem {error} />{/if}

<Loaded from={purposes}>
  {#snippet children(list)}
    {#if list.length === 0}
      <p class="card muted">{t("purposes.none")}</p>
    {:else}
      <div class="card flush scroll-x">
        <table>
          <thead>
            <tr>
              <th scope="col">{t("purposes.purpose")}</th>
              <th scope="col">{t("purposes.instrument")}</th>
              <th scope="col">{t("purposes.data")}</th>
              <th scope="col">{t("purposes.kind")}</th>
              <th scope="col">{t("purposes.revision")}</th>
              <th scope="col">{t("purposes.enabled")}</th>
            </tr>
          </thead>
          <tbody>
            {#each list as purpose (purpose.purpose)}
              <tr data-purpose={purpose.purpose}>
                <th scope="row"><code>{purpose.purpose}</code></th>
                <td>{label("instrument", purpose.instrument)}</td>
                <td>{label("class", purpose.class)} · {label("owner", purpose.owner)}</td>
                <td>{purpose.optional ? t("purposes.optional") : t("purposes.required")}</td>
                <td>{purpose.revision}</td>
                <td>
                  <Toggle
                    checked={purpose.enabled}
                    label={t("purposes.enable_named", { purpose: purpose.purpose })}
                    onchange={(next) => change(purpose.purpose, next)}
                  />
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/snippet}
</Loaded>
