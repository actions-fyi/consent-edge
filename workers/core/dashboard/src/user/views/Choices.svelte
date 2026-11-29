<script lang="ts">
  /** The subject's choices: one card per purpose, optional ones with their switch. */
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { ApiError } from "../../shared/api/client.ts";
  import { t, time } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import type { Session, UserApi } from "../api.ts";
  import { router, variant } from "../app.svelte.ts";
  import PurposeCard from "../components/PurposeCard.svelte";
  import { groupChoices, policyShown } from "../purpose-view.ts";
  import type { ChoiceView } from "../api.ts";

  let { api }: { api: UserApi; session: Omit<Session, "token"> } = $props();

  const data = resource(async () => {
    const [choices, documents] = await Promise.all([
      api.choices(variant()),
      api.documents(variant()),
    ]);
    return { choices, documents };
  });

  let error = $state<unknown>(undefined);
  let announced = $state("");
  /** What to tell the user next to a purpose's switch, by purpose. */
  let notes = $state<Record<string, string>>({});

  async function decide(choice: ChoiceView, granted: boolean): Promise<void> {
    error = undefined;
    delete notes[choice.purpose];
    try {
      await api.choose(
        choice.purpose,
        granted,
        policyShown(choice, data.value?.documents ?? []),
      );
      await data.reload();
      announced = granted ? t("user.choice.saved_on") : t("user.choice.saved_off");
    } catch (caught) {
      const retryAt = caught instanceof ApiError ? caught.problem?.["retryAt"] : undefined;
      if (
        caught instanceof ApiError &&
        caught.code === "withdrawn_recently" &&
        typeof retryAt === "string"
      ) {
        // Not a failure of the page: core does not let a consent follow a withdrawal at once.
        notes[choice.purpose] = t("user.choice.recently_withdrawn", { when: time(retryAt) });
      } else {
        error = caught;
      }
      throw caught;
    }
  }
</script>

<PageHead title={t("user.choices.title")} lead={t("user.choices.lead")} />

<p class="visually-hidden" role="status" aria-live="polite">{announced}</p>
{#if error !== undefined}<Problem {error} />{/if}

<Loaded from={data}>
  {#snippet children({ choices })}
    {@const groups = groupChoices(choices.purposes)}
    {@const documentPrompts = choices.prompts.filter((prompt) => prompt.kind !== "consent")}
    {#if documentPrompts.length > 0}
      <div class="notice" role="status" data-testid="document-prompts">
        <span class="grow">{t("user.choices.documents_prompt")}</span>
        <a class="button small" href={router.href("/documents")}>{t("user.nav.documents")}</a>
      </div>
    {/if}

    {#if choices.purposes.length === 0}
      <p class="card muted">{t("user.choices.none")}</p>
    {/if}

    {#if groups.consent.length > 0}
      <section class="stack" aria-labelledby="choices-consent">
        <div class="stack tight">
          <h2 id="choices-consent">{t("user.choices.consent_title")}</h2>
          <p class="lead">{t("user.choices.consent_text")}</p>
        </div>
        {#each groups.consent as choice (choice.purpose)}
          <PurposeCard
            {choice}
            prompted={choices.prompts.some(
              (prompt) => prompt.kind === "consent" && prompt.purpose === choice.purpose,
            )}
            note={notes[choice.purpose]}
            onchange={(granted) => decide(choice, granted)}
          />
        {/each}
      </section>
    {/if}

    {#if groups.other.length > 0}
      <section class="stack" aria-labelledby="choices-other">
        <div class="stack tight">
          <h2 id="choices-other">{t("user.choices.other_title")}</h2>
          <p class="lead">{t("user.choices.other_text")}</p>
        </div>
        {#each groups.other as choice (choice.purpose)}
          <PurposeCard {choice} />
        {/each}
      </section>
    {/if}
  {/snippet}
</Loaded>
