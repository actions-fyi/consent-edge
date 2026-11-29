<script lang="ts">
  /**
   * A document's sections compared with the version in force: added, removed and changed
   * sections in reading order, changed words marked. Each mark is also named in text, so the
   * comparison does not rely on colour.
   */
  import { t } from "../i18n/locale.svelte.ts";
  import { summarise, type SectionChange } from "../lib/diff.ts";

  interface Props {
    changes: readonly SectionChange[];
    /** Also shows the sections that did not change. */
    showUnchanged?: boolean;
  }
  let { changes, showUnchanged = false }: Props = $props();

  const summary = $derived(summarise(changes));
  const visible = $derived(
    showUnchanged ? changes : changes.filter((change) => change.kind !== "unchanged"),
  );
</script>

<div class="stack">
  <p data-testid="diff-summary">
    {t("diff.summary", {
      changed: summary.changed,
      added: summary.added,
      removed: summary.removed,
      unchanged: summary.unchanged,
    })}
  </p>
  {#if visible.length === 0}
    <p class="muted">{t("diff.none")}</p>
  {/if}
  {#each visible as change, index (index)}
    <section class={["diff-section", change.kind]} data-kind={change.kind}>
      <p class="diff-kind">{t(`diff.kind.${change.kind}`)}</p>
      {#if change.kind === "changed"}
        <p class="diff-text">
          {#each change.parts as part, partIndex (partIndex)}{#if part.kind === "same"}{part.text}{:else if part.kind === "added"}<ins
                ><span class="visually-hidden">{t("diff.inserted")}{" "}</span>{part.text}</ins
              >{:else}<del><span class="visually-hidden">{t("diff.deleted")}{" "}</span>{part.text}</del
              >{/if}{/each}
        </p>
      {:else}
        <p class="diff-text">{change.section.text}</p>
      {/if}
    </section>
  {/each}
</div>
