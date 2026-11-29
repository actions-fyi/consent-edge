<script lang="ts" generics="T">
  /** Shows a loaded value, or that it is loading, or why loading failed. */
  import type { Snippet } from "svelte";
  import { t } from "../i18n/locale.svelte.ts";
  import type { Resource } from "../lib/resource.svelte.ts";
  import Problem from "./Problem.svelte";

  interface Props {
    from: Resource<T>;
    children: Snippet<[T]>;
  }
  let { from, children }: Props = $props();
</script>

{#if from.error !== undefined}
  <Problem error={from.error} retry={() => void from.reload()} />
{/if}
{#if from.value !== undefined}
  {@render children(from.value)}
{:else if from.loading}
  <p class="muted" role="status">{t("state.loading")}</p>
{/if}
