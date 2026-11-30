<script lang="ts">
  /** One policy version as it is or was served to this visitor. */
  import Loaded from "../../shared/components/Loaded.svelte";
  import Markdown from "../../shared/components/Markdown.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { date, t } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import type { UserApi } from "../api.ts";
  import { router } from "../app.svelte.ts";

  let { api, number }: { api: UserApi; number: number } = $props();

  // The view is created anew for each version, so the first value is the only one.
  // svelte-ignore state_referenced_locally
  const version = resource(() => api.version(number));
</script>

<PageHead title={t("user.versions.version", { number })}>
  {#snippet actions()}
    <a class="button quiet" href={router.href("/versions")}>{t("user.versions.back")}</a>
  {/snippet}
</PageHead>

<Loaded from={version}>
  {#snippet children(view)}
    {#if view.state === "in_force"}
      <p class="small muted">{t("user.versions.in_force", { when: date(view.effectiveAt) })}</p>
    {:else}
      <div class="notice warn" role="note">
        <span class="grow">{t("user.versions.old")}</span>
        <a class="button small" href={router.href("/versions")}>{t("user.versions.back")}</a>
      </div>
    {/if}
    <article class="card" data-testid="policy-text">
      <Markdown text={view.markdown} level={2} />
    </article>
  {/snippet}
</Loaded>
