<script lang="ts">
  /** Writes or changes one deployer section and where it is placed. */
  import { DOCUMENTS } from "@consentedge/schema";
  import Confirm from "../../shared/components/Confirm.svelte";
  import Markdown from "../../shared/components/Markdown.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { label, t } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { api, router } from "../app.svelte.ts";
  import { sectionInput, type SectionDraft } from "../section-form.ts";

  /** The placement to change; null for a new section. */
  let { id }: { id: string | null } = $props();

  const apps = resource(() => api.apps());

  let draft = $state<SectionDraft>({
    document: "privacy_notice",
    text: "",
    owner: "deployer",
    app: "",
    locale: "",
    regions: "",
    position: "after",
    sort: 0,
  });
  // The view is created anew for each section, so the first value is the only one.
  // svelte-ignore state_referenced_locally
  let loading = $state(id !== null);
  let saving = $state(false);
  let removing = $state(false);
  let error = $state<unknown>(undefined);

  $effect(() => {
    if (id === null) return;
    void (async () => {
      try {
        const found = (await api.sections()).find((candidate) => candidate.id === id);
        if (found) {
          draft = {
            document: found.document,
            text: found.text,
            owner: found.owner,
            app: found.app ?? "",
            locale: found.locale ?? "",
            regions: found.regions?.join(", ") ?? "",
            position: found.position,
            sort: found.sort,
          };
        } else {
          error = new Error("not found");
        }
      } catch (caught) {
        error = caught;
      } finally {
        loading = false;
      }
    })();
  });

  async function save(): Promise<void> {
    saving = true;
    error = undefined;
    try {
      await api.saveSection(id, sectionInput(draft));
      router.navigate("/sections");
    } catch (caught) {
      error = caught;
    } finally {
      saving = false;
    }
  }

  async function remove(): Promise<void> {
    if (id === null) return;
    await api.deleteSection(id);
    router.navigate("/sections");
  }
</script>

<PageHead title={id === null ? t("sections.new") : t("sections.edit")} />

{#if loading}
  <p class="muted" role="status">{t("state.loading")}</p>
{:else}
  <form
    class="card stack"
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <div class="field">
      <label for="section-text">{t("sections.text")}</label>
      <textarea
        id="section-text"
        required
        rows="10"
        aria-describedby="section-text-hint"
        bind:value={draft.text}
      ></textarea>
      <span class="hint" id="section-text-hint">{t("sections.text_hint")}</span>
    </div>

    <div class="form-grid">
      <div class="field">
        <label for="section-document">{t("sections.document")}</label>
        <select id="section-document" bind:value={draft.document}>
          {#each DOCUMENTS as name (name)}
            <option value={name}>{label("document", name)}</option>
          {/each}
        </select>
      </div>
      <div class="field">
        <label for="section-app">{t("policy.app")}</label>
        <select id="section-app" bind:value={draft.app}>
          <option value="">{t("sections.every_app")}</option>
          {#each apps.value ?? [] as candidate (candidate.id)}
            <option value={candidate.id}>{candidate.id}</option>
          {/each}
        </select>
      </div>
      <div class="field">
        <label for="section-locale">{t("sections.locale")}</label>
        <input
          id="section-locale"
          type="text"
          autocomplete="off"
          aria-describedby="section-locale-hint"
          bind:value={draft.locale}
        />
        <span class="hint" id="section-locale-hint">{t("sections.locale_hint")}</span>
      </div>
      <div class="field">
        <label for="section-regions">{t("sections.regions")}</label>
        <input
          id="section-regions"
          type="text"
          autocomplete="off"
          aria-describedby="section-regions-hint"
          bind:value={draft.regions}
        />
        <span class="hint" id="section-regions-hint">{t("sections.regions_hint")}</span>
      </div>
      <div class="field">
        <label for="section-position">{t("sections.position")}</label>
        <select id="section-position" bind:value={draft.position}>
          <option value="before">{t("sections.position.before")}</option>
          <option value="after">{t("sections.position.after")}</option>
        </select>
      </div>
      <div class="field">
        <label for="section-sort">{t("sections.sort")}</label>
        <input id="section-sort" type="number" step="1" bind:value={draft.sort} />
      </div>
      <div class="field">
        <label for="section-owner">{t("sections.owner")}</label>
        <select id="section-owner" bind:value={draft.owner}>
          <option value="deployer">{t("section.owner.deployer")}</option>
          <option value="catalogue">{t("section.owner.catalogue")}</option>
        </select>
      </div>
    </div>

    {#if draft.text.trim() !== ""}
      <section class="stack tight" aria-labelledby="section-preview">
        <h2 id="section-preview">{t("sections.preview")}</h2>
        <div class="diff-section"><Markdown text={draft.text} level={3} /></div>
      </section>
    {/if}

    <p class="small muted prose">{t("sections.save_note")}</p>
    {#if error !== undefined}<Problem {error} />{/if}

    <div class="row between">
      <div class="row">
        <button type="submit" class="button primary" disabled={saving}>{t("action.save")}</button>
        <a class="button" href={router.href("/sections")}>{t("action.cancel")}</a>
      </div>
      {#if id !== null}
        <button type="button" class="button danger" onclick={() => (removing = true)}
          >{t("sections.remove")}</button
        >
      {/if}
    </div>
  </form>

  <Confirm
    bind:open={removing}
    title={t("sections.remove")}
    confirm={t("sections.remove")}
    danger
    onconfirm={remove}
  >
    {t("sections.remove_text")}
  </Confirm>
{/if}
