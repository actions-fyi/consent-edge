<script lang="ts">
  /**
   * What a comparison of two policies found (protocol §5): the reasons with their tiers, the
   * revision rules that are broken, the notes, and the declarations people are asked about
   * again.
   */
  import { label, t } from "../../shared/i18n/locale.svelte.ts";
  import type { StoredComparison } from "../api.ts";
  import { tierTone } from "../tones.ts";

  interface Props {
    comparison: Pick<StoredComparison, "reasons" | "errors" | "notes" | "askAgain" | "text">;
    /** True for a first version: there is nothing to compare with. */
    first?: boolean;
  }
  let { comparison, first = false }: Props = $props();
</script>

<div class="stack">
  {#if comparison.errors.length > 0}
    <div class="notice danger" role="alert" data-testid="rule-violations">
      <div class="grow stack tight">
        <strong>{t("policy.errors")}</strong>
        <ul>
          {#each comparison.errors as error, index (index)}
            <li>
              {label("policy.error", error.code)}
              {#if error.declaration}· <code>{error.declaration}</code>{/if}
            </li>
          {/each}
        </ul>
      </div>
    </div>
  {/if}
  {#if comparison.reasons.length === 0}
    <p class="muted">
      {first
        ? t("policy.reasons_first")
        : comparison.text === "editorial"
          ? t("policy.reasons_text_only")
          : t("policy.reasons_none")}
    </p>
  {:else}
    <ul class="plain-list stack tight" data-testid="reasons">
      {#each comparison.reasons as reason, index (index)}
        <li class="row top">
          <span class={["badge", tierTone(reason.tier)]}>{label("tier", reason.tier)}</span>
          <span class="grow">
            {label("reason", reason.code)}
            · <code>{reason.declaration}</code>
            {#if reason.subject}· <code>{reason.subject}</code>{/if}
          </span>
        </li>
      {/each}
    </ul>
  {/if}
  {#if comparison.notes.length > 0}
    <div class="notice warn" role="note" data-testid="comparison-notes">
      <ul class="grow">
        {#each comparison.notes as note, index (index)}
          <li>{label("policy.note", note.code)} · <code>{note.declaration}</code></li>
        {/each}
      </ul>
    </div>
  {/if}
  {#if comparison.askAgain.length > 0}
    <p data-testid="ask-again">
      {t("policy.ask_again")}
      {#each comparison.askAgain as id, index (id)}{index > 0 ? ", " : ""}<code>{id}</code>{/each}
    </p>
  {/if}
</div>
