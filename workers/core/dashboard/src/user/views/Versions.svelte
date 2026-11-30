<script lang="ts">
  /** The policy versions that are or were in force for this service, and which one was answered. */
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { date, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import type { UserApi } from "../api.ts";
  import { router } from "../app.svelte.ts";

  let { api }: { api: UserApi } = $props();

  const versions = resource(() => api.versions());
</script>

<PageHead title={t("user.versions.title")} lead={t("user.versions.lead")} />

<Loaded from={versions}>
  {#snippet children(view)}
    <p data-testid="answered">
      {view.answered
        ? t("user.versions.answered", {
            number: view.answered.version,
            when: date(view.answered.at),
          })
        : t("user.versions.not_answered")}
    </p>
    {#if view.versions.length === 0}
      <p class="card muted">{t("user.versions.none")}</p>
    {:else}
      <ul class="plain-list stack" data-testid="versions">
        {#each view.versions as version (version.number)}
          <li class="card row between">
            <div class="stack tight grow">
              <h2>
                <a href={router.href(`/versions/${version.number}`)}
                  >{t("user.versions.version", { number: version.number })}</a
                >
              </h2>
              <p class="small muted">
                {t("user.versions.in_force", { when: date(version.inForceAt) })}
                {#if version.supersededAt}
                  · {t("user.versions.until", { when: date(version.supersededAt) })}
                {/if}
                · {label("tier", version.tier)}
              </p>
            </div>
            {#if version.state === "in_force"}
              <span class="badge ok">{t("user.versions.current")}</span>
            {:else}
              <span class="badge">{t("user.versions.earlier")}</span>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  {/snippet}
</Loaded>
