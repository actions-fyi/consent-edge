<script lang="ts">
  /** Renders running text of a section: emphasis, code and links to web and mail addresses. */
  import type { Inline as InlinePart } from "../lib/markdown.ts";
  // A component that renders itself for nested markup: Svelte resolves the import at run time.
  // oxlint-disable-next-line import/no-self-import, import/no-cycle
  import Self from "./Inline.svelte";

  let { parts }: { parts: readonly InlinePart[] } = $props();
</script>

{#each parts as part, index (index)}{#if part.type === "text"}{part.text}{:else if part.type === "strong"}<strong
      ><Self parts={part.children} /></strong
    >{:else if part.type === "emphasis"}<em><Self parts={part.children} /></em
    >{:else if part.type === "code"}<code>{part.text}</code>{:else if part.type === "link"}<a
      href={part.href}
      rel="noopener noreferrer"><Self parts={part.children} /></a
    >{/if}{/each}
