<script lang="ts">
  /**
   * One document: the version in force or an earlier one, readable in full, with the list of all
   * published versions.
   *
   * The privacy notice informs; nobody is asked to agree to it. When it changed, showing it is
   * recorded as `notice_shown` (legal rule N2). Terms and agreements are accepted actively, with a
   * button, never by reading or by silence (legal rule T1).
   */
  import Loaded from "../../shared/components/Loaded.svelte";
  import Markdown from "../../shared/components/Markdown.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { date, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { describeSubject } from "../../shared/lib/subject.ts";
  import type { Session, UserApi } from "../api.ts";
  import { router, variant } from "../app.svelte.ts";
  import { acceptanceOwedBy, asksForAcceptance, owesNotice } from "../purpose-view.ts";

  interface Props {
    api: UserApi;
    session: Omit<Session, "token">;
    document: string;
    /** The ID of an earlier version to read; null for the version in force. */
    version: string | null;
  }
  let { api, session, document: name, version }: Props = $props();

  const canRecord = $derived(describeSubject(session.subject).kind !== "device");

  const data = resource(async () => {
    const [documents, choices] = await Promise.all([
      api.documents(variant()),
      api.choices(variant()),
    ]);
    const inForce = documents.find((candidate) => candidate.document === name) ?? null;
    // The history of the variant the user reads: one language and region, not all of them.
    const versions = await api.versions(
      name,
      inForce ? { locale: inForce.locale, region: inForce.region } : {},
    );
    const shown =
      version === null || version === inForce?.id ? inForce : await api.version(version);
    return {
      inForce,
      shown,
      versions,
      prompts: choices.prompts,
      owed: acceptanceOwedBy(name, choices.purposes),
    };
  });

  let noted = $state(false);
  let accepting = $state(false);
  let error = $state<unknown>(undefined);

  // Showing the changed document is what is recorded; the user is not asked to do anything.
  $effect(() => {
    const loaded = data.value;
    if (!loaded?.inForce || loaded.shown?.id !== loaded.inForce.id) return;
    if (noted || !canRecord || !owesNotice(name, loaded.prompts)) return;
    noted = true;
    void api.noticeShown(loaded.inForce.id).catch(() => {
      noted = false;
    });
  });

  /** Accepts for the session's subject, or for `subject`: the organisation the person acts in. */
  async function accept(id: string, subject?: string): Promise<void> {
    accepting = true;
    error = undefined;
    try {
      await api.accept(id, subject);
      await data.reload();
    } catch (caught) {
      error = caught;
    } finally {
      accepting = false;
    }
  }
</script>

<PageHead title={label("document", name)}>
  {#snippet actions()}
    <a class="button quiet" href={router.href("/documents")}>{t("user.documents.back")}</a>
  {/snippet}
</PageHead>

<Loaded from={data}>
  {#snippet children({ inForce, shown, versions, prompts, owed })}
    {#if shown === null}
      <p class="card muted">{t("user.documents.not_published")}</p>
    {:else}
      {@const current = shown.id === inForce?.id}
      {#if !current}
        <div class="notice warn" role="note">
          <span class="grow">{t("user.documents.earlier", { when: date(shown.effectiveAt) })}</span>
          <a class="button small" href={router.href(`/documents/${encodeURIComponent(name)}`)}
            >{t("user.documents.to_current")}</a
          >
        </div>
      {:else if name === "privacy_notice"}
        <p class="notice" role="note" data-testid="notice-info">
          {t("user.documents.notice_info")}
          {#if noted}{t("user.documents.notice_recorded")}{/if}
        </p>
      {:else if inForce}
        {@const organisation = inForce.organisation}
        {@const asked = asksForAcceptance(name, prompts)}
        {@const mayAccept = session.authority.includes("terms.accept")}
        <!-- The organisation first: core names it first, and its members wait for it. -->
        {#if organisation && asked && owed.organisation && organisation.acceptance !== "accepted"}
          <div class="notice warn" data-testid="org-acceptance">
            <span class="grow"
              >{t("user.documents.org_accept_text", {
                org: describeSubject(organisation.subject).id,
              })}</span
            >
            <button
              type="button"
              class="button primary"
              disabled={accepting || !mayAccept}
              onclick={() => void accept(inForce.id, organisation.subject)}
              >{t("user.documents.org_accept")}</button
            >
          </div>
          {#if !mayAccept}
            <p class="small muted">{t("user.documents.org_accept_no_authority")}</p>
          {/if}
        {:else if organisation?.acceptance === "accepted"}
          <p class="notice ok" role="note" data-testid="org-accepted">
            {t("user.documents.org_accepted_revision", {
              org: describeSubject(organisation.subject).id,
              revision: organisation.acceptedRevision ?? 0,
            })}
          </p>
        {/if}
        {#if asked && inForce.acceptance !== "accepted" && (owed.subject || !owed.organisation || !organisation)}
          <div class="notice warn" data-testid="acceptance">
            <span class="grow">{t("user.documents.accept_text")}</span>
            <button
              type="button"
              class="button primary"
              disabled={accepting || !mayAccept}
              onclick={() => void accept(inForce.id)}>{t("user.documents.accept")}</button
            >
          </div>
          {#if !mayAccept}
            <p class="small muted">{t("user.documents.accept_no_authority")}</p>
          {/if}
        {:else if inForce.acceptance === "accepted"}
          <p class="notice ok" role="note" data-testid="accepted">
            {t("user.documents.accepted_revision", { revision: inForce.acceptedRevision ?? 0 })}
          </p>
        {/if}
      {/if}
      {#if error !== undefined}<Problem {error} />{/if}

      <article class="card stack" lang={shown.locale}>
        <p class="small muted">
          {t("user.documents.in_force", { when: date(shown.effectiveAt) })} · {shown.locale} ·
          {shown.region}
        </p>
        {#each shown.sections as section (section.hash)}
          <Markdown text={section.text} level={2} />
        {/each}
      </article>
    {/if}

    <section class="card stack" aria-labelledby="doc-versions">
      <h2 id="doc-versions">{t("user.documents.versions")}</h2>
      {#if versions.length === 0}
        <p class="muted">{t("user.documents.not_published")}</p>
      {:else}
        <ul class="plain-list stack tight" data-testid="versions">
          {#each versions as entry (entry.id)}
            <li class="row">
              <a
                href={router.href(
                  entry.id === inForce?.id
                    ? `/documents/${encodeURIComponent(name)}`
                    : `/documents/${encodeURIComponent(name)}/${encodeURIComponent(entry.id)}`,
                )}
                aria-current={entry.id === shown?.id ? "true" : undefined}
                >{t("user.documents.version_from", { when: date(entry.effectiveAt) })}</a
              >
              <span class="small muted">{entry.locale} · {entry.region}</span>
              {#if entry.id === inForce?.id}
                <span class="badge ok">{t("user.documents.current")}</span>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/snippet}
</Loaded>
