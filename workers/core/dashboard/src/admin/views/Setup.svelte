<script lang="ts">
  /**
   * The setup wizard. The privacy contact is required: nobody can approve policy versions
   * without one, and the banner stays until one is named. The template variable values and the
   * rights sections can be filled in now or later on the same pages.
   */
  import Markdown from "../../shared/components/Markdown.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { t } from "../../shared/i18n/locale.svelte.ts";
  import { api, router, setup } from "../app.svelte.ts";
  import VariableRows from "../components/VariableRows.svelte";
  import { rightsOf, setupDraft, setupInput, variablesOf, type SetupDraft } from "../setup-form.ts";

  const STEPS = ["contact", "variables", "rights", "review"] as const;

  let step = $state(0);
  let draft = $state<SetupDraft | null>(null);
  let touched = $state(false);
  let saving = $state(false);
  let saved = $state(false);
  let error = $state<unknown>(undefined);
  let heading: HTMLHeadingElement | undefined = $state();

  // The form starts from what is stored, once that has arrived.
  $effect(() => {
    const status = setup.value;
    if (status === undefined || draft !== null) return;
    draft = setupDraft(status.settings);
  });

  const contactMissing = $derived((draft?.privacyContact.trim() ?? "") === "");
  const stepName = $derived(STEPS[step] ?? "contact");
  /** Once a contact is named, only that person changes the values approved versions use. */
  const locked = $derived(
    setup.value !== undefined &&
      setup.value.settings.privacyContact !== null &&
      !setup.value.isPrivacyContact,
  );

  function go(to: number): void {
    touched = true;
    if (to > 0 && contactMissing) {
      step = 0;
      return;
    }
    step = Math.max(0, Math.min(STEPS.length - 1, to));
    saved = false;
    queueMicrotask(() => heading?.focus());
  }

  async function finish(): Promise<void> {
    if (draft === null || contactMissing) return go(0);
    saving = true;
    error = undefined;
    try {
      await api.saveSetup(setupInput(draft));
      await setup.reload();
      saved = true;
    } catch (caught) {
      error = caught;
    } finally {
      saving = false;
    }
  }
</script>

<PageHead title={t("setup.title")} lead={t("setup.lead")} />

{#if draft}
  <ol class="tags" aria-label={t("setup.steps")}>
    {#each STEPS as name, index (name)}
      <li>
        <button
          type="button"
          class={["badge", "step", index === step ? "info" : ""]}
          aria-current={index === step ? "step" : undefined}
          onclick={() => go(index)}>{index + 1}. {t(`setup.step.${name}`)}</button
        >
      </li>
    {/each}
  </ol>

  <form
    class="card stack"
    novalidate
    onsubmit={(event) => {
      event.preventDefault();
      if (step < STEPS.length - 1) go(step + 1);
      else void finish();
    }}
  >
    <h2 bind:this={heading} tabindex="-1">{t(`setup.step.${stepName}`)}</h2>

    {#if locked && stepName !== "contact"}
      <p class="notice warn" role="note">
        {t("setup.locked", { contact: setup.value?.settings.privacyContact ?? "" })}
      </p>
    {/if}

    {#if stepName === "contact"}
      <p class="prose">{t("setup.contact.text")}</p>
      <div class="field prose">
        <label for="privacy-contact">{t("setup.contact.label")}</label>
        <input
          id="privacy-contact"
          type="text"
          autocomplete="off"
          required
          aria-required="true"
          aria-invalid={touched && contactMissing}
          aria-describedby="privacy-contact-hint privacy-contact-error"
          bind:value={draft.privacyContact}
        />
        <span class="hint" id="privacy-contact-hint"
          >{t("setup.contact.hint", { identity: setup.value?.identity ?? "" })}</span
        >
        <span class="error" id="privacy-contact-error" role="alert"
          >{touched && contactMissing ? t("setup.contact.required") : ""}</span
        >
      </div>
      {#if setup.value && draft.privacyContact.trim().toLowerCase() !== setup.value.identity}
        <p>
          <button
            type="button"
            class="button small"
            onclick={() => {
              if (draft && setup.value) draft.privacyContact = setup.value.identity;
            }}>{t("setup.contact.use_me")}</button
          >
        </p>
      {/if}
    {:else if stepName === "variables"}
      <p class="prose">{t("setup.variables.text")}</p>
      <VariableRows bind:rows={draft.variables} prefix="setup-var" />
    {:else if stepName === "rights"}
      <p class="prose">{t("setup.rights.text")}</p>
      {#each draft.rights as section, index (index)}
        <fieldset class="stack" data-testid="rights-section">
          <legend>{t("setup.rights.section", { number: index + 1 })}</legend>
          <div class="form-grid">
            <div class="field">
              <label for={`rights-where-${index}`}>{t("setup.rights.jurisdiction")}</label>
              <input
                id={`rights-where-${index}`}
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="EU, US-CA"
                bind:value={section.jurisdiction}
              />
              <span class="hint">{t("setup.rights.jurisdiction_hint")}</span>
            </div>
            <div class="field">
              <label for={`rights-locale-${index}`}>{t("setup.rights.locale")}</label>
              <input
                id={`rights-locale-${index}`}
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="en"
                bind:value={section.locale}
              />
              <span class="hint">{t("setup.rights.locale_hint")}</span>
            </div>
          </div>
          <div class="field">
            <label for={`rights-text-${index}`}>{t("setup.rights.markdown")}</label>
            <textarea id={`rights-text-${index}`} rows="6" bind:value={section.markdown}
            ></textarea>
            <span class="hint">{t("setup.rights.markdown_hint")}</span>
          </div>
          <div>
            <button
              type="button"
              class="button small quiet"
              onclick={() => draft?.rights.splice(index, 1)}
              >{t("setup.rights.remove", { number: index + 1 })}</button
            >
          </div>
        </fieldset>
      {/each}
      <p>
        <button
          type="button"
          class="button small"
          onclick={() => draft?.rights.push({ jurisdiction: "", locale: "", markdown: "" })}
          >{t("setup.rights.add")}</button
        >
      </p>
    {:else}
      {@const variables = Object.entries(variablesOf(draft.variables))}
      {@const rights = rightsOf(draft.rights)}
      <dl class="facts">
        <dt>{t("setup.contact.label")}</dt>
        <dd>{draft.privacyContact.trim()}</dd>
        {#each variables as [name, value] (name)}
          <dt><code>{name}</code></dt>
          <dd>{value}</dd>
        {/each}
        <dt>{t("setup.step.rights")}</dt>
        <dd>
          {rights.length === 0 ? t("setup.rights.none") : t("setup.rights.count", { count: rights.length })}
        </dd>
      </dl>
      {#each rights as section, index (index)}
        <section class="diff-section stack tight">
          <p class="diff-kind">
            {section.jurisdiction.join(", ") || t("setup.rights.everywhere")}
            · {section.locale ?? t("setup.rights.every_locale")}
          </p>
          <Markdown text={section.markdown} level={3} />
        </section>
      {/each}
      <p class="prose muted">{t("setup.review.text")}</p>
    {/if}

    {#if error !== undefined}<Problem {error} />{/if}
    {#if saved}
      <div class="notice ok" role="status">
        <span class="grow">{t("setup.saved")}</span>
        <a class="button small" href={router.href("/")}>{t("setup.to_overview")}</a>
      </div>
    {/if}

    <div class="row between">
      <button type="button" class="button" disabled={step === 0} onclick={() => go(step - 1)}
        >{t("action.back")}</button
      >
      {#if step < STEPS.length - 1}
        <button type="submit" class="button primary">{t("action.next")}</button>
      {:else}
        <button type="submit" class="button primary" disabled={saving}
          >{setup.value?.complete ? t("setup.save") : t("setup.finish")}</button
        >
      {/if}
    </div>
  </form>
{:else if setup.loading}
  <p class="muted" role="status">{t("state.loading")}</p>
{/if}
