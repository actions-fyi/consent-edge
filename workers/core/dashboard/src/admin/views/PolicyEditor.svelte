<script lang="ts">
  /**
   * The policy and declaration editor for a site without the SDK (protocol §3): the `PRIVACY.md`
   * as text, a form for the attributes of each declaration, and validation as you type. The
   * issues and their line numbers are the schema package's parser's. Saving hands the text to
   * core, which gives it the next version number; the privacy contact then approves it.
   */
  import { BASE_CATEGORIES, parsePrivacyMd } from "@consentedge/schema";
  import type { PolicyComparison } from "@consentedge/schema";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { label, t } from "../../shared/i18n/locale.svelte.ts";
  import { api, router } from "../app.svelte.ts";
  import Comparison from "../components/Comparison.svelte";
  import DeclarationForm from "../components/DeclarationForm.svelte";
  import SourceEditor from "../components/SourceEditor.svelte";
  import { editBase, siteKind, type SiteKind } from "../findings.ts";
  import {
    candidateOf,
    candidateWithHeader,
    compareWith,
    fixRevisions,
    headerOf,
    skeleton,
    withoutDeclaration,
    type HeaderDraft,
  } from "../policy-editor.ts";
  import { tierTone } from "../tones.ts";

  let { app }: { app: string } = $props();

  let source = $state("");
  let loading = $state(true);
  let error = $state<unknown>(undefined);
  let kind = $state<SiteKind>("none");
  /** The version the text was taken from; null for a first policy. */
  let base = $state<number | null>(null);
  /** The version in force and its text: what the change is compared with. */
  let inForce = $state<{ number: number; content: string } | null>(null);
  let editor: SourceEditor | undefined = $state();

  /** The declaration open in the form: an ID, `null` for a new one, `undefined` for none. */
  let editing = $state<string | null | undefined>(undefined);
  let header = $state<HeaderDraft | null>(null);
  let headerIssues = $state<string[]>([]);

  let saving = $state(false);
  let saveError = $state<unknown>(undefined);
  let known = $state<number | null>(null);
  let refused = $state<{ line: number; message: string }[]>([]);

  $effect(() => {
    void (async () => {
      try {
        // The view is created anew for each site.
        // svelte-ignore state_referenced_locally
        const versions = await api.versions(app);
        kind = siteKind(versions);
        const from = editBase(versions);
        const current = versions.find((entry) => entry.version.state === "in_force");
        if (current) {
          const detail = await api.version(app, current.version.number);
          inForce = { number: detail.version.number, content: detail.content };
        }
        if (from) {
          base = from.version.number;
          source =
            from.version.number === inForce?.number
              ? inForce.content
              : (await api.version(app, from.version.number)).content;
        } else {
          source = skeleton(app);
        }
      } catch (caught) {
        error = caught;
      } finally {
        loading = false;
      }
    })();
  });

  const parsed = $derived(parsePrivacyMd(source));
  const issues = $derived(parsed.ok ? [] : parsed.issues);

  let comparison = $state<PolicyComparison | null>(null);
  $effect(() => {
    const content = source;
    const against = inForce?.content ?? null;
    let stale = false;
    const timer = setTimeout(() => {
      void compareWith(against, content).then((result) => {
        if (!stale) comparison = result;
      });
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  });

  const fixable = $derived(
    comparison?.errors.some(
      (entry) =>
        entry.code === "breaking_without_revision" ||
        entry.code === "revision_raised_without_breaking_change",
    ) ?? false,
  );

  function applyHeader(): void {
    if (!parsed.ok || header === null) return;
    const next = candidateWithHeader(parsed.policy, header);
    if (next.result.ok) {
      source = next.content;
      header = null;
      headerIssues = [];
    } else {
      headerIssues = next.result.issues.map(
        (issue) => `${t("editor.line", { line: issue.line })}: ${issue.message}`,
      );
    }
  }

  function remove(id: string): void {
    if (!parsed.ok) return;
    source = candidateOf(withoutDeclaration(parsed.policy, id)).content;
  }

  async function save(): Promise<void> {
    saving = true;
    saveError = undefined;
    known = null;
    refused = [];
    try {
      const answer = await api.author(app, source);
      if (answer.status === "invalid") refused = answer.issues;
      else if (answer.status === "known") known = answer.version.number;
      else router.navigate(`/policy/${encodeURIComponent(app)}/${answer.version.number}`);
    } catch (caught) {
      saveError = caught;
    } finally {
      saving = false;
    }
  }
</script>

<PageHead title={t("editor.title", { app })} lead={t("editor.lead")}>
  {#snippet actions()}
    <a class="button quiet" href={router.href(`/policy/${encodeURIComponent(app)}`)}
      >{t("policy.back")}</a
    >
  {/snippet}
</PageHead>

{#if error !== undefined}
  <Problem {error} />
{:else if loading}
  <p class="muted" role="status">{t("state.loading")}</p>
{:else}
  {#if kind === "served"}
    <p class="notice warn" role="note" data-testid="served-warning">{t("editor.served_warning")}</p>
  {/if}
  <p class="small muted" data-testid="editor-base">
    {base === null ? t("editor.base_none") : t("editor.base", { number: base })}
  </p>

  <section class="card stack" aria-labelledby="editor-text">
    <h2 id="editor-text"><label for="policy-source">{t("editor.text")}</label></h2>
    <p class="small muted prose" id="policy-source-hint">{t("editor.text_hint")}</p>
    <SourceEditor
      bind:this={editor}
      bind:value={source}
      id="policy-source"
      flagged={issues.map((issue) => issue.line)}
      invalid={issues.length > 0}
      describedby="policy-source-hint policy-validation"
    />
    <div id="policy-validation" aria-live="polite">
      {#if parsed.ok}
        <p class="notice ok" data-testid="validation">
          {t("editor.valid", { count: parsed.policy.declarations.length })}
        </p>
      {:else}
        <div class="notice danger" data-testid="validation">
          <div class="grow stack tight">
            <strong>{t("editor.issues", { count: issues.length })}</strong>
            <ul class="plain-list stack tight" data-testid="issues">
              {#each issues as issue, index (index)}
                <li>
                  <button
                    type="button"
                    class="button small quiet"
                    onclick={() => editor?.goToLine(issue.line)}
                    >{t("editor.line", { line: issue.line })}</button
                  >
                  {issue.message} <code class="small">{issue.code}</code>
                </li>
              {/each}
            </ul>
          </div>
        </div>
      {/if}
    </div>
  </section>

  <section class="card stack" aria-labelledby="editor-declarations">
    <h2 id="editor-declarations">{t("editor.declarations")}</h2>
    {#if !parsed.ok}
      <p class="muted">{t("editor.form_needs_valid")}</p>
    {:else if editing !== undefined}
      <h3>
        {editing === null ? t("editor.add") : t("editor.edit_named", { id: editing })}
      </h3>
      {#key editing}
        <DeclarationForm
          policy={parsed.policy}
          original={editing}
          onapply={(content) => {
            source = content;
            editing = undefined;
          }}
          oncancel={() => (editing = undefined)}
        />
      {/key}
    {:else}
      <p class="small muted prose">{t("editor.declarations_text")}</p>
      <div class="scroll-x">
        <table class="compact" data-testid="declarations">
          <thead>
            <tr>
              <th scope="col">{t("editor.field.id")}</th>
              <th scope="col">{t("editor.field.optional")}</th>
              <th scope="col">{t("editor.field.category")}</th>
              <th scope="col">{t("editor.patterns")}</th>
              <th scope="col"><span class="visually-hidden">{t("table.actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {#each parsed.policy.declarations as declaration (declaration.id)}
              <tr>
                <th scope="row">
                  <code>{declaration.id}</code>
                  <span class="small muted"
                    >{t("editor.revision_n", { revision: declaration.revision })}</span
                  >
                </th>
                <td>{t(`editor.optional.${declaration.optional}`)}</td>
                <td>{label("category", declaration.category)}</td>
                <td class="small mono">
                  {[
                    ...declaration.cookies,
                    ...declaration.storage,
                    ...declaration.scripts,
                    ...declaration.hosts,
                  ].join(", ") || "–"}
                </td>
                <td>
                  <div class="row">
                    <button
                      type="button"
                      class="button small"
                      aria-label={t("editor.edit_named", { id: declaration.id })}
                      onclick={() => (editing = declaration.id)}>{t("action.edit")}</button
                    >
                    <button
                      type="button"
                      class="button small quiet"
                      aria-label={t("editor.remove_named", { id: declaration.id })}
                      onclick={() => remove(declaration.id)}>{t("action.remove")}</button
                    >
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <div class="row">
        <button type="button" class="button" onclick={() => (editing = null)}
          >{t("editor.add")}</button
        >
        {#if header === null}
          <button
            type="button"
            class="button"
            onclick={() => {
              if (parsed.ok) header = headerOf(parsed.policy);
            }}>{t("editor.header")}</button
          >
        {/if}
      </div>
      {#if header !== null}
        <form
          class="stack"
          data-testid="header-form"
          onsubmit={(event) => {
            event.preventDefault();
            applyHeader();
          }}
        >
          <h3>{t("editor.header")}</h3>
          <div class="field narrow">
            <label for="policy-locale">{t("policy.locale")}</label>
            <input
              id="policy-locale"
              class="mono"
              type="text"
              autocomplete="off"
              spellcheck="false"
              bind:value={header.locale}
            />
          </div>
          <fieldset class="stack">
            <legend>{t("editor.categories")}</legend>
            <p class="small muted">{t("editor.categories_text")}</p>
            {#each header.categories as category, index (index)}
              <div class="row top">
                <div class="field grow">
                  <label for={`cat-id-${index}`}>{t("editor.category.id")}</label>
                  <input
                    id={`cat-id-${index}`}
                    class="mono"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    bind:value={category.id}
                  />
                </div>
                <div class="field grow">
                  <label for={`cat-base-${index}`}>{t("editor.category.base")}</label>
                  <select id={`cat-base-${index}`} bind:value={category.base}>
                    {#each BASE_CATEGORIES as baseCategory (baseCategory)}
                      <option value={baseCategory}>{label("category", baseCategory)}</option>
                    {/each}
                  </select>
                </div>
                <div class="field grow">
                  <label for={`cat-label-${index}`}>{t("editor.category.label")}</label>
                  <input
                    id={`cat-label-${index}`}
                    type="text"
                    autocomplete="off"
                    bind:value={category.label}
                  />
                </div>
                <button
                  type="button"
                  class="button small quiet field-action"
                  aria-label={t("editor.category.remove", { id: category.id || String(index + 1) })}
                  onclick={() => header?.categories.splice(index, 1)}>{t("action.remove")}</button
                >
              </div>
            {/each}
            <p>
              <button
                type="button"
                class="button small"
                onclick={() =>
                  header?.categories.push({ id: "", base: "measurement", label: "" })}
                >{t("editor.category.add")}</button
              >
            </p>
          </fieldset>
          {#if headerIssues.length > 0}
            <div class="notice danger" role="alert">
              <ul class="small">
                {#each headerIssues as issue (issue)}<li>{issue}</li>{/each}
              </ul>
            </div>
          {/if}
          <div class="row">
            <button type="submit" class="button primary">{t("editor.header_apply")}</button>
            <button type="button" class="button" onclick={() => (header = null)}
              >{t("action.cancel")}</button
            >
          </div>
        </form>
      {/if}
    {/if}
  </section>

  <section class="card stack" aria-labelledby="editor-compare">
    <h2 id="editor-compare">{t("editor.compare")}</h2>
    {#if inForce === null}
      <p class="muted">{t("editor.compare_first")}</p>
    {:else if comparison === null}
      <p class="muted">{t("editor.compare_invalid")}</p>
    {:else}
      <p>
        {t("policy.compared_with", { number: inForce.number })}
        <span class={["badge", tierTone(comparison.tier)]} data-testid="editor-tier"
          >{label("tier", comparison.tier)}</span
        >
        <span class="small muted">{t(`tier.${comparison.tier}.meaning`)}</span>
      </p>
      {#if comparison.changed}
        <Comparison {comparison} />
      {:else}
        <p class="muted">{t("editor.compare_same")}</p>
      {/if}
      {#if fixable}
        <div>
          <button
            type="button"
            class="button"
            onclick={async () => {
              source = await fixRevisions(inForce?.content ?? null, source);
            }}>{t("editor.fix_revisions")}</button
          >
        </div>
      {/if}
    {/if}
  </section>

  {#if saveError !== undefined}<Problem error={saveError} />{/if}
  {#if known !== null}
    <div class="notice" role="status">
      <span class="grow">{t("editor.known", { number: known })}</span>
      <a class="button small" href={router.href(`/policy/${encodeURIComponent(app)}/${known}`)}
        >{t("editor.open_version")}</a
      >
    </div>
  {/if}
  {#if refused.length > 0}
    <div class="notice danger" role="alert">
      <div class="grow stack tight">
        <strong>{t("editor.refused")}</strong>
        <ul class="small">
          {#each refused as issue, index (index)}
            <li>{t("editor.line", { line: issue.line })}: {issue.message}</li>
          {/each}
        </ul>
      </div>
    </div>
  {/if}
  <div class="row">
    <button
      type="button"
      class="button primary"
      disabled={saving || !parsed.ok || editing !== undefined}
      onclick={() => void save()}>{t("editor.save")}</button
    >
    <span class="small muted">{t("editor.save_hint")}</span>
  </div>
{/if}
