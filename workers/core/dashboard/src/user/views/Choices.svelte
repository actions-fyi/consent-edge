<script lang="ts">
  /**
   * The party's choices, grouped by category, the text of each block next to its switch. A
   * consent given here is recorded with its proof like one given on the consent page: the page
   * records the interaction from when it is shown until the press (surface `portal`) with the
   * schema package's trace functions, and sends nothing before a switch is pressed.
   */
  import { onDestroy } from "svelte";
  import { ApiError } from "../../shared/api/client.ts";
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { date, t } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { describeSubject } from "../../shared/lib/subject.ts";
  import { ProofError, recordPage } from "../../shared/lib/trace-recorder.ts";
  import type { DeletionGuidance } from "@consentedge/schema";
  import type { ChoiceDeclaration, SessionInfo, UserApi } from "../api.ts";
  import { router } from "../app.svelte.ts";
  import DeclarationCard, { type Press } from "../components/DeclarationCard.svelte";
  import { allDeclarations, blockTitle, missingDependencies, tally } from "../choice-view.ts";

  let { api, session }: { api: UserApi; session: SessionInfo } = $props();

  /** Requests are the data subject's own: not for a device, not without the authority. */
  const mayRequest = $derived(
    session.authority.includes("data.request") &&
      describeSubject(session.subject).kind !== "device",
  );

  const choices = resource(() => api.choices());
  // The interaction with this page, kept in memory until a switch is pressed.
  const recorder = recordPage(window);
  onDestroy(() => recorder.stop());

  let error = $state<unknown>(undefined);
  let proofFailed = $state(false);
  let announced = $state("");
  /** What to tell the person next to a declaration's switch, by declaration. */
  let notes = $state<Record<string, string>>({});
  /** What is left for the person to delete themselves after their last press, by declaration. */
  let guidance = $state<Record<string, DeletionGuidance[]>>({});

  async function allow(declaration: ChoiceDeclaration, press: Press): Promise<void> {
    error = undefined;
    proofFailed = false;
    delete notes[declaration.id];
    delete guidance[declaration.id];
    try {
      const proof = recorder.proof({ surface: "portal", id: "confirm", ...press });
      await api.grant([declaration.id], proof);
      recorder.restart();
      await choices.reload();
      announced = t("user.choice.saved_on");
      notes[declaration.id] = announced;
    } catch (caught) {
      if (caught instanceof ProofError) proofFailed = true;
      else error = caught;
      throw caught;
    }
  }

  async function withdraw(declaration: ChoiceDeclaration): Promise<void> {
    error = undefined;
    proofFailed = false;
    delete notes[declaration.id];
    delete guidance[declaration.id];
    try {
      const withdrawn = await api.withdraw([declaration.id]);
      guidance[declaration.id] = withdrawn.guidance;
      await choices.reload();
      announced = t("user.choice.saved_off");
      notes[declaration.id] = announced;
    } catch (caught) {
      error = caught;
      throw caught;
    }
  }

  async function erase(declaration: ChoiceDeclaration): Promise<void> {
    error = undefined;
    delete notes[declaration.id];
    try {
      const request = await api.fileRequest("erasure", declaration.id);
      guidance[declaration.id] = request.guidance;
      announced = t("user.choice.erase_filed", { deadline: date(request.deadline) });
    } catch (caught) {
      if (!(caught instanceof ApiError) || caught.code !== "request_open") throw caught;
      announced = t("user.choice.erase_open");
    }
    notes[declaration.id] = announced;
  }
</script>

<PageHead title={t("user.choices.title")} lead={t("user.choices.lead")} />

<p class="visually-hidden" role="status" aria-live="polite">{announced}</p>
{#if error !== undefined}<Problem {error} />{/if}
{#if proofFailed}
  <p class="notice danger" role="alert">{t("user.choice.proof_failed")}</p>
{/if}

<Loaded from={choices}>
  {#snippet children(view)}
    {@const all = allDeclarations(view)}
    {@const count = tally(view)}
    {#if view.policy === null}
      <p class="card muted">{t("user.choices.none")}</p>
    {:else}
      <p class="small muted" data-testid="policy-in-force">
        {t("user.choices.version", {
          number: view.policy.number,
          when: date(view.policy.effectiveAt),
        })}
        <a href={router.href(`/versions/${view.policy.number}`)}>{t("user.choices.read")}</a>
        {#if count.optional > 0}
          · <span data-testid="tally"
            >{t("user.choices.tally", { on: count.on, optional: count.optional })}</span
          >
        {/if}
      </p>
      {#if view.missing.length > 0}
        <p class="notice warn" role="alert">{t("user.choices.unavailable")}</p>
      {/if}
      {#if !view.mayConsent}
        <p class="notice" role="note" data-testid="read-only">{t("user.choices.read_only")}</p>
      {/if}
      {#if view.gpc}
        <p class="notice" role="note" data-testid="gpc-note">{t("user.choices.gpc")}</p>
      {/if}
      <p class="prose muted">{t("user.choices.equal")}</p>
    {/if}

    {#each view.categories as category (category.id)}
      <section
        class="stack"
        aria-labelledby={`category-${category.id}`}
        data-category={category.id}
      >
        <h2 id={`category-${category.id}`}>{category.label}</h2>
        {#each category.declarations as declaration (declaration.id)}
          <DeclarationCard
            {declaration}
            mayConsent={view.mayConsent}
            since={view.state.grants[declaration.id]?.since}
            needs={missingDependencies(declaration, all).map(blockTitle)}
            note={notes[declaration.id]}
            guidance={guidance[declaration.id] ?? []}
            onallow={(press) => allow(declaration, press)}
            onwithdraw={() => withdraw(declaration)}
            onerase={mayRequest && declaration.optional ? () => erase(declaration) : undefined}
          />
        {/each}
      </section>
    {/each}
  {/snippet}
</Loaded>
