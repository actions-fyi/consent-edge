<script lang="ts">
  /** The documents in force for this app: privacy notice, terms and the others. */
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { date, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import type { UserApi } from "../api.ts";
  import { router, variant } from "../app.svelte.ts";
  import { acceptanceOwedBy, asksForAcceptance, owesNotice } from "../purpose-view.ts";

  let { api }: { api: UserApi } = $props();

  const data = resource(async () => {
    const [documents, choices] = await Promise.all([
      api.documents(variant()),
      api.choices(variant()),
    ]);
    return { documents, prompts: choices.prompts, purposes: choices.purposes };
  });
</script>

<PageHead title={t("user.documents.title")} lead={t("user.documents.lead")} />

<Loaded from={data}>
  {#snippet children({ documents, prompts, purposes })}
    {#if documents.length === 0}
      <p class="card muted">{t("user.documents.none")}</p>
    {/if}
    {#each documents as document (document.id)}
      <article class="card stack" aria-labelledby={`doc-${document.document}`}>
        <div class="row between top">
          <h2 id={`doc-${document.document}`} class="grow">
            <a href={router.href(`/documents/${encodeURIComponent(document.document)}`)}
              >{label("document", document.document)}</a
            >
          </h2>
          {#if asksForAcceptance(document.document, prompts)}
            {@const owed = acceptanceOwedBy(document.document, purposes)}
            <span class="badge warn"
              >{t(
                document.organisation && owed.organisation && !owed.subject
                  ? "user.documents.org_needs_acceptance"
                  : "user.documents.needs_acceptance",
              )}</span
            >
          {:else if owesNotice(document.document, prompts)}
            <span class="badge info">{t("user.documents.updated")}</span>
          {:else if document.document !== "privacy_notice" && document.acceptance === "accepted"}
            <span class="badge ok">{t("user.documents.accepted")}</span>
          {/if}
        </div>
        <p class="small muted">
          {t("user.documents.in_force", { when: date(document.effectiveAt) })}
          · {document.locale} · {document.region}
        </p>
      </article>
    {/each}
  {/snippet}
</Loaded>
