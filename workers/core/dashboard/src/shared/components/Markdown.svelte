<script lang="ts">
  /**
   * Renders a section text. The text is read into a tree and rendered as elements, so nothing in
   * it can become markup. Headings start at `level` so that a section fits under the view's own
   * headings, in an outline without gaps.
   */
  import type { Block } from "../lib/markdown.ts";
  import { parseMarkdown } from "../lib/markdown.ts";
  import Inline from "./Inline.svelte";

  interface Props {
    /** The section text, or blocks already read from it. */
    text?: string;
    blocks?: readonly Block[];
    /** The heading level the text's shallowest heading is rendered at (2 to 6). */
    level?: number;
  }
  let { text = "", blocks, level = 3 }: Props = $props();

  const tree = $derived(blocks ?? parseMarkdown(text));
  // The shallowest heading of the text is rendered at `level`, whatever depth the author used.
  const shallowest = $derived(
    Math.min(6, ...tree.flatMap((block) => (block.type === "heading" ? [block.level] : []))),
  );
  const heading = (depth: number): string =>
    `h${Math.max(1, Math.min(6, level + depth - shallowest))}`;
</script>

<div class="text">
  {#each tree as block, index (index)}
    {#if block.type === "heading"}
      <svelte:element this={heading(block.level)}><Inline parts={block.children} /></svelte:element>
    {:else if block.type === "paragraph"}
      <p><Inline parts={block.children} /></p>
    {:else}
      <svelte:element this={block.ordered ? "ol" : "ul"}>
        {#each block.items as item, itemIndex (itemIndex)}
          <li><Inline parts={item} /></li>
        {/each}
      </svelte:element>
    {/if}
  {/each}
</div>
