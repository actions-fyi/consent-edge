<script lang="ts">
  /**
   * What is left for the user to do themselves after a withdrawal or an erasure request
   * (protocol §12, "Deletion guidance"): data that went to somebody the service cannot delete
   * at. The text comes from the policy and is shown as plain text; a link is shown only when it
   * is a web address.
   */
  import type { DeletionGuidance } from "@consentedge/schema";
  import { t } from "../../shared/i18n/locale.svelte.ts";
  import { isSafeHref } from "../../shared/lib/markdown.ts";

  let { guidance }: { guidance: readonly DeletionGuidance[] } = $props();
</script>

{#if guidance.length > 0}
  <div class="notice warn" role="note" data-testid="deletion-guidance">
    <div class="grow stack tight">
      <strong>{t("user.guidance.title")}</strong>
      <span class="small">{t("user.guidance.text")}</span>
      <ul class="small">
        {#each guidance as entry (`${entry.declaration} ${entry.kind} ${entry.pattern}`)}
          <li>
            {entry.text}
            {#if entry.link !== undefined && isSafeHref(entry.link)}
              <a href={entry.link} rel="noopener noreferrer">{t("user.guidance.link")}</a>
            {/if}
          </li>
        {/each}
      </ul>
    </div>
  </div>
{/if}
