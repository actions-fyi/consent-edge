<script lang="ts">
  /**
   * A text field for a `PRIVACY.md` with line numbers beside it. Lines that have an issue are
   * marked in the margin; the issues themselves are listed by the view, in words.
   */
  interface Props {
    value: string;
    id: string;
    /** The lines to mark, counted from 1. */
    flagged?: readonly number[];
    describedby?: string | undefined;
    invalid?: boolean;
  }
  let { value = $bindable(), id, flagged = [], describedby, invalid = false }: Props = $props();

  let area: HTMLTextAreaElement | undefined = $state();
  let gutter: HTMLDivElement | undefined = $state();

  const count = $derived(value.split("\n").length);
  const marked = $derived(new Set(flagged));

  /** Puts the cursor at the start of a line and brings the line into view. */
  export function goToLine(line: number): void {
    if (!area) return;
    const lines = value.split("\n");
    const target = Math.max(1, Math.min(line, lines.length));
    let offset = 0;
    for (let index = 0; index < target - 1; index++) offset += (lines[index]?.length ?? 0) + 1;
    area.focus();
    area.setSelectionRange(offset, offset + (lines[target - 1]?.length ?? 0));
    const lineHeight = area.scrollHeight / Math.max(1, lines.length);
    area.scrollTop = Math.max(0, (target - 4) * lineHeight);
  }
</script>

<div class="editor">
  <div class="editor-lines" aria-hidden="true" bind:this={gutter}>
    {#each { length: count } as _, index (index)}
      <span class={{ flagged: marked.has(index + 1) }}>{index + 1}</span>
    {/each}
  </div>
  <textarea
    {id}
    bind:this={area}
    bind:value
    wrap="off"
    spellcheck="false"
    autocomplete="off"
    aria-invalid={invalid}
    aria-describedby={describedby}
    onscroll={() => {
      if (gutter && area) gutter.scrollTop = area.scrollTop;
    }}></textarea>
</div>
