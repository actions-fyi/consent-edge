<script lang="ts">
  /**
   * The setup wizard. The privacy contact is required: nobody can approve policy versions without
   * one, and the banner stays until one is named. Languages, regions and the controller's details
   * have defaults and can be changed later on the same pages.
   */
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { t } from "../../shared/i18n/locale.svelte.ts";
  import { api, router, setup } from "../app.svelte.ts";
  import {
    CONTROLLER_FIELDS,
    listOf,
    setupInput,
    type SetupDraft,
    type VariableRow,
  } from "../setup-form.ts";

  const STEPS = ["contact", "variants", "controller", "review"] as const;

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
    const known = new Set<string>(CONTROLLER_FIELDS.map((field) => `controller.${field}`));
    draft = {
      privacyContact: status.settings.privacyContact ?? "",
      locales: status.settings.locales.join(", "),
      regions: status.settings.regions.join(", "),
      controller: Object.fromEntries(
        CONTROLLER_FIELDS.map((field) => [
          field,
          status.settings.variables[`controller.${field}`] ?? "",
        ]),
      ),
      extra: Object.entries(status.settings.variables)
        .filter(([name]) => !known.has(name))
        .map(([name, value]): VariableRow => ({ name, value })),
    };
  });

  const contactMissing = $derived((draft?.privacyContact.trim() ?? "") === "");
  const stepName = $derived(STEPS[step] ?? "contact");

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
          class={["badge", index === step ? "info" : ""]}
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
    {:else if stepName === "variants"}
      <p class="prose">{t("setup.variants.text")}</p>
      <div class="form-grid">
        <div class="field">
          <label for="locales">{t("setup.variants.locales")}</label>
          <input id="locales" type="text" autocomplete="off" bind:value={draft.locales} />
          <span class="hint">{t("setup.variants.locales_hint")}</span>
        </div>
        <div class="field">
          <label for="regions">{t("setup.variants.regions")}</label>
          <input id="regions" type="text" autocomplete="off" bind:value={draft.regions} />
          <span class="hint">{t("setup.variants.regions_hint")}</span>
        </div>
      </div>
    {:else if stepName === "controller"}
      <p class="prose">{t("setup.controller.text")}</p>
      <div class="form-grid">
        {#each CONTROLLER_FIELDS as field (field)}
          <div class="field">
            <label for={`controller-${field}`}>{t(`setup.controller.${field}`)}</label>
            <input
              id={`controller-${field}`}
              type="text"
              autocomplete="off"
              bind:value={draft.controller[field]}
            />
            <span class="hint"><code>{`{{controller.${field}}}`}</code></span>
          </div>
        {/each}
      </div>
      <fieldset class="stack">
        <legend>{t("setup.variables.title")}</legend>
        <p class="hint small muted">{t("setup.variables.text")}</p>
        {#each draft.extra as row, index (index)}
          <div class="row top">
            <div class="field grow">
              <label for={`var-name-${index}`}>{t("setup.variables.name")}</label>
              <input id={`var-name-${index}`} type="text" autocomplete="off" bind:value={row.name} />
            </div>
            <div class="field grow">
              <label for={`var-value-${index}`}>{t("setup.variables.value")}</label>
              <input
                id={`var-value-${index}`}
                type="text"
                autocomplete="off"
                bind:value={row.value}
              />
            </div>
            <button
              type="button"
              class="button small quiet"
              aria-label={t("setup.variables.remove", { name: row.name })}
              onclick={() => draft?.extra.splice(index, 1)}>{t("action.remove")}</button
            >
          </div>
        {/each}
        <p>
          <button
            type="button"
            class="button small"
            onclick={() => draft?.extra.push({ name: "", value: "" })}
            >{t("setup.variables.add")}</button
          >
        </p>
      </fieldset>
    {:else}
      <dl class="facts">
        <dt>{t("setup.contact.label")}</dt>
        <dd>{draft.privacyContact.trim()}</dd>
        <dt>{t("setup.variants.locales")}</dt>
        <dd>{listOf(draft.locales).join(", ")}</dd>
        <dt>{t("setup.variants.regions")}</dt>
        <dd>{listOf(draft.regions).join(", ")}</dd>
        {#each Object.entries(setupInput(draft).variables ?? {}) as [name, value] (name)}
          <dt><code>{name}</code></dt>
          <dd>{value}</dd>
        {/each}
      </dl>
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
