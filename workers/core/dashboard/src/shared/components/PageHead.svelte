<script lang="ts">
  /** The heading of a view. Sets the document title and takes focus when the view opens. */
  import type { Snippet } from "svelte";
  import { t } from "../i18n/locale.svelte.ts";

  interface Props {
    title: string;
    lead?: string | undefined;
    /** Buttons and links that belong to the view as a whole. */
    actions?: Snippet;
  }
  let { title, lead, actions }: Props = $props();

  let heading: HTMLHeadingElement | undefined = $state();

  $effect(() => {
    document.title = `${title} – ${t("app.name")}`;
  });
  // A view that replaces another moves focus to its heading, so keyboard and screen-reader users
  // continue where the new content starts.
  $effect(() => {
    if (document.body.dataset["navigated"] === "true") heading?.focus();
  });
</script>

<div class="stack tight">
  <div class="page-head">
    <h1 bind:this={heading} tabindex="-1">{title}</h1>
    {#if actions}<div class="row no-print">{@render actions()}</div>{/if}
  </div>
  {#if lead}<p class="lead">{lead}</p>{/if}
</div>
