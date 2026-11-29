<script lang="ts">
  /**
   * One policy version for review: what it is, why its change has the tier it has, and its text
   * compared with the version it replaces. Only the privacy contact can approve or reject.
   */
  import Confirm from "../../shared/components/Confirm.svelte";
  import DiffView from "../../shared/components/DiffView.svelte";
  import Loaded from "../../shared/components/Loaded.svelte";
  import Markdown from "../../shared/components/Markdown.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { date, dateTime, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { shortHash } from "../../shared/i18n/format.ts";
  import { diffSections } from "../../shared/lib/diff.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { api, router, setup } from "../app.svelte.ts";
  import { stateTone, tierTone } from "../tones.ts";

  let { id }: { id: string } = $props();

  const version = resource(() => api.policyVersion(id));
  const mayDecide = $derived(setup.value?.isPrivacyContact === true);

  let approving = $state(false);
  let rejecting = $state(false);
  let showUnchanged = $state(false);
  let view = $state<"changes" | "text">("changes");

  async function approve(): Promise<void> {
    await api.approve(id);
    await version.reload();
  }
  async function reject(): Promise<void> {
    await api.reject(id);
    await version.reload();
  }
</script>

<Loaded from={version}>
  {#snippet children(row)}
    {@const changes = diffSections(row.previous?.sections ?? [], row.sections)}
    <PageHead
      title={t("policy.detail_title", {
        document: label("document", row.version.document),
        app: row.app,
      })}
    >
      {#snippet actions()}
        <a class="button quiet" href={router.href("/policy")}>{t("policy.back")}</a>
      {/snippet}
    </PageHead>

    <section class="card stack" aria-labelledby="pv-facts">
      <h2 id="pv-facts" class="visually-hidden">{t("policy.facts")}</h2>
      <dl class="facts">
        <dt>{t("policy.state")}</dt>
        <dd>
          <span class={["badge", stateTone(row.state)]} data-testid="version-state"
            >{label("policy.state", row.state)}</span
          >
          {#if row.state === "approved" || row.state === "published"}
            <span class="small muted"
              >{t("policy.approved_by", {
                who: row.approvedBy ?? "–",
                when: dateTime(row.approvedAt),
              })}</span
            >
          {:else if row.state === "rejected"}
            <span class="small muted"
              >{row.rejectedBy === "superseded"
                ? t("policy.superseded")
                : t("policy.rejected_by", {
                    who: row.rejectedBy ?? "–",
                    when: dateTime(row.rejectedAt),
                  })}</span
            >
          {/if}
        </dd>
        <dt>{t("policy.variant")}</dt>
        <dd>{row.version.locale} · {row.version.region}</dd>
        <dt>{t("policy.effective")}</dt>
        <dd>
          {dateTime(row.version.effectiveAt)}
          {#if row.publishedAt}
            <span class="small muted"
              >{t("policy.published_at", { when: dateTime(row.publishedAt) })}</span
            >
          {/if}
        </dd>
        <dt>{t("policy.tier")}</dt>
        <dd>
          <span class={["badge", tierTone(row.tier)]}>{label("tier", row.tier)}</span>
          <span class="small muted">{t(`tier.${row.tier}.meaning`)}</span>
        </dd>
        {#if row.manifestInfo}
          <dt>{t("policy.submission")}</dt>
          <dd>
            {t("policy.submission_text", {
              commit: row.manifestInfo.commit,
              declared: row.manifestInfo.tier ? label("tier", row.manifestInfo.tier) : "–",
              minimum: row.manifestInfo.minimumTier
                ? label("tier", row.manifestInfo.minimumTier)
                : "–",
            })}
          </dd>
        {/if}
        <dt>{t("policy.revision")}</dt>
        <dd>{row.revision}</dd>
        <dt>{t("policy.id")}</dt>
        <dd><code title={row.id}>{shortHash(row.id, 16)}</code></dd>
      </dl>
    </section>

    <section class="card stack" aria-labelledby="pv-reasons">
      <h2 id="pv-reasons">{t("policy.reasons")}</h2>
      {#if row.reasons.length === 0}
        <p class="muted">
          {row.previous ? t("policy.reasons_none") : t("policy.reasons_first")}
        </p>
      {:else}
        <ul class="plain-list stack tight" data-testid="reasons">
          {#each row.reasons as reason, index (index)}
            <li class="row top">
              <span class={["badge", tierTone(reason.tier)]}>{label("tier", reason.tier)}</span>
              <span class="grow">
                {label("reason", reason.code)}
                {#if reason.purpose}· <code>{reason.purpose}</code>{/if}
                {#if reason.feature}· <code>{reason.feature}</code>{/if}
                {#if reason.subject}· <code>{reason.subject}</code>{/if}
              </span>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <section class="card stack" aria-labelledby="pv-text">
      <div class="row between">
        <h2 id="pv-text">
          {view === "changes" ? t("policy.changes") : t("policy.full_text")}
        </h2>
        <div class="row">
          {#if view === "changes" && row.previous}
            <label class="check small">
              <input type="checkbox" bind:checked={showUnchanged} />
              {t("policy.show_unchanged")}
            </label>
          {/if}
          <button
            type="button"
            class="button small"
            onclick={() => (view = view === "changes" ? "text" : "changes")}
            >{view === "changes" ? t("policy.show_text") : t("policy.show_changes")}</button
          >
        </div>
      </div>
      {#if view === "changes"}
        <p class="small muted">
          {row.previous
            ? t("policy.compared_with", { when: date(row.previous.effectiveAt) })
            : t("policy.first_version")}
        </p>
        <DiffView {changes} showUnchanged={showUnchanged || !row.previous} />
      {:else}
        <div class="stack">
          {#each row.sections as section (section.hash)}
            <article class="stack tight">
              <Markdown text={section.text} level={3} />
              <p class="small muted">
                {label("section.owner", section.owner)} · <code>{shortHash(section.hash)}</code>
              </p>
            </article>
          {/each}
        </div>
      {/if}
    </section>

    {#if row.state === "pending"}
      <section class="card stack" aria-labelledby="pv-decide">
        <h2 id="pv-decide">{t("policy.decide")}</h2>
        <p class="prose" id="pv-decide-who">
          {mayDecide
            ? t("policy.decide_text")
            : t("policy.decide_not_contact", {
                contact: setup.value?.settings.privacyContact ?? t("policy.decide_no_contact"),
              })}
        </p>
        <div class="row">
          <button
            type="button"
            class="button primary"
            disabled={!mayDecide}
            aria-describedby="pv-decide-who"
            onclick={() => (approving = true)}>{t("policy.approve")}</button
          >
          <button
            type="button"
            class="button danger"
            disabled={!mayDecide}
            aria-describedby="pv-decide-who"
            onclick={() => (rejecting = true)}>{t("policy.reject")}</button
          >
        </div>
      </section>
    {/if}

    <Confirm
      bind:open={approving}
      title={t("policy.approve_title")}
      confirm={t("policy.approve")}
      onconfirm={approve}
    >
      {t("policy.approve_text", { when: dateTime(row.version.effectiveAt) })}
    </Confirm>
    <Confirm
      bind:open={rejecting}
      title={t("policy.reject_title")}
      confirm={t("policy.reject")}
      danger
      onconfirm={reject}
    >
      {t("policy.reject_text")}
    </Confirm>
  {/snippet}
</Loaded>
