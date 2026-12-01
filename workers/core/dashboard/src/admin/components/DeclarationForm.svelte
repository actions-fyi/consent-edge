<script lang="ts">
  /**
   * The attributes of one declaration as a form (protocol §3): ID, revision, whether it needs
   * consent, the owner of the data, category, jurisdiction, dependencies, data items, recipients,
   * the cookie, storage, script and host patterns, the zones it is active in and how its data
   * is deleted where the SDK cannot, with the text block people read. Every
   * change is written as a `PRIVACY.md` and read again by the schema package's parser, so the
   * issues shown are the parser's, with the line of the file they are on.
   */
  import {
    BASE_CATEGORIES,
    DATA_OWNERS,
    DELETION_METHODS,
    HOLDING_TARGET_KINDS,
    OPERATIONS,
  } from "@consentedge/schema";
  import type { Policy } from "@consentedge/schema";
  import { label, t } from "../../shared/i18n/locale.svelte.ts";
  import {
    candidateWith,
    draftOf,
    emptyDraft,
    issueField,
    type DeclarationDraft,
  } from "../policy-editor.ts";

  interface Props {
    /** The policy the declaration belongs to, as the text now parses. */
    policy: Policy;
    /** The ID of the declaration to change; null for a new one. */
    original: string | null;
    /** Takes the file with the change applied. Called only when it has no issues. */
    onapply: (content: string) => void;
    oncancel: () => void;
  }
  let { policy, original, onapply, oncancel }: Props = $props();

  // The form is created anew for each declaration, so the first value is the only one.
  // svelte-ignore state_referenced_locally
  const existing = policy.declarations.find((entry) => entry.id === original);
  let draft = $state<DeclarationDraft>(existing ? draftOf(existing) : emptyDraft());
  let touched = $state(false);

  const candidate = $derived(candidateWith(policy, original, draft));
  const issues = $derived(candidate.result.ok ? [] : candidate.result.issues);
  const located = $derived(
    issues.map((issue) =>
      Object.assign({}, issue, { field: issueField(candidate.content, issue) }),
    ),
  );
  const bad = $derived(new Set(located.map((issue) => issue.field)));
  const textIssue = $derived(
    located.some(
      (issue) =>
        issue.field === null &&
        (issue.code === "optional_without_text" || issue.code === "invalid_template"),
    ),
  );
  const categories = $derived([
    ...new Set([
      ...BASE_CATEGORIES,
      ...policy.categories.map((category) => category.id),
      ...(draft.category === "" ? [] : [draft.category]),
    ]),
  ]);
  const others = $derived(
    policy.declarations.map((entry) => entry.id).filter((id) => id !== original),
  );
  const show = $derived(touched || original !== null);

  const LISTS = [
    ["cookies", "cookies", "session, _stats_*"],
    ["storage", "storage", "cart.*"],
    ["scripts", "scripts", "cdn.example.com/tag/*.js, /js/stats.js"],
    ["hosts", "hosts", "*.analytics.example.com"],
    ["recipients", "recipients", "example-analytics"],
    ["jurisdiction", "jurisdiction", "EU, US-CA"],
    ["zones", "zones", "/portal/*, /shop/*"],
    ["dependsOn", "depends-on", ""],
  ] as const;

  function toggle(row: number, operation: (typeof OPERATIONS)[number], on: boolean): void {
    const target = draft.data[row];
    if (!target) return;
    target.operations = on
      ? OPERATIONS.filter((entry) => entry === operation || target.operations.includes(entry))
      : target.operations.filter((entry) => entry !== operation);
  }
</script>

<form
  class="stack"
  novalidate
  data-testid="declaration-form"
  oninput={() => (touched = true)}
  onsubmit={(event) => {
    event.preventDefault();
    touched = true;
    if (candidate.result.ok) onapply(candidate.content);
  }}
>
  <div class="form-grid">
    <div class="field">
      <label for="decl-id">{t("editor.field.id")}</label>
      <input
        id="decl-id"
        class="mono"
        type="text"
        autocomplete="off"
        spellcheck="false"
        aria-invalid={show && bad.has("id")}
        aria-describedby="decl-id-hint"
        bind:value={draft.id}
      />
      <span class="hint" id="decl-id-hint">{t("editor.field.id_hint")}</span>
    </div>
    <div class="field">
      <label for="decl-revision">{t("editor.field.revision")}</label>
      <input
        id="decl-revision"
        type="number"
        min="1"
        step="1"
        aria-invalid={show && bad.has("revision")}
        aria-describedby="decl-revision-hint"
        bind:value={draft.revision}
      />
      <span class="hint" id="decl-revision-hint">{t("editor.field.revision_hint")}</span>
    </div>
    <div class="field">
      <label for="decl-optional">{t("editor.field.optional")}</label>
      <select
        id="decl-optional"
        aria-describedby="decl-optional-hint"
        value={draft.optional ? "true" : "false"}
        onchange={(event) => (draft.optional = event.currentTarget.value === "true")}
      >
        <option value="true">{t("editor.optional.true")}</option>
        <option value="false">{t("editor.optional.false")}</option>
      </select>
      <span class="hint" id="decl-optional-hint">{t("editor.field.optional_hint")}</span>
    </div>
    <div class="field">
      <label for="decl-owner">{t("editor.field.owner")}</label>
      <select id="decl-owner" aria-invalid={show && bad.has("owner")} bind:value={draft.owner}>
        {#each DATA_OWNERS as owner (owner)}
          <option value={owner}>{label("owner", owner)}</option>
        {/each}
      </select>
    </div>
    <div class="field">
      <label for="decl-category">{t("editor.field.category")}</label>
      <select
        id="decl-category"
        aria-invalid={show && bad.has("category")}
        aria-describedby="decl-category-hint"
        bind:value={draft.category}
      >
        <option value="">{draft.optional ? t("form.choose") : t("editor.category.default")}</option>
        {#each categories as category (category)}
          <option value={category}>{label("category", category)}</option>
        {/each}
      </select>
      <span class="hint" id="decl-category-hint">{t("editor.field.category_hint")}</span>
    </div>
    <div class="field">
      <label for="decl-retention">{t("editor.field.retention")}</label>
      <input
        id="decl-retention"
        class="mono"
        type="text"
        autocomplete="off"
        spellcheck="false"
        placeholder="P90D"
        aria-invalid={show && bad.has("retention")}
        aria-describedby="decl-retention-hint"
        bind:value={draft.retention}
      />
      <span class="hint" id="decl-retention-hint">{t("editor.field.retention_hint")}</span>
    </div>
  </div>

  <fieldset class="stack">
    <legend>{t("editor.patterns")}</legend>
    <div class="form-grid">
      {#each LISTS as [member, attribute, placeholder] (member)}
        <div class="field">
          <label for={`decl-${attribute}`}>{t(`editor.field.${attribute}`)}</label>
          <input
            id={`decl-${attribute}`}
            class="mono"
            type="text"
            autocomplete="off"
            spellcheck="false"
            {placeholder}
            aria-invalid={show && bad.has(attribute)}
            aria-describedby={`decl-${attribute}-hint`}
            bind:value={draft[member]}
          />
          <span class="hint" id={`decl-${attribute}-hint`}
            >{t(`editor.field.${attribute}_hint`)}{#if attribute === "depends-on" && others.length > 0}{" "}{others.join(
                ", ",
              )}{/if}</span
          >
        </div>
      {/each}
    </div>
  </fieldset>

  <fieldset class="stack">
    <legend>{t("editor.field.data")}</legend>
    <p class="small muted">{t("editor.field.data_hint")}</p>
    {#each draft.data as row, index (index)}
      <div class="row top" data-testid="data-row">
        <div class="field grow">
          <label for={`decl-data-${index}`}>{t("editor.data.item")}</label>
          <input
            id={`decl-data-${index}`}
            class="mono"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="contact.email"
            aria-invalid={show && bad.has("data")}
            bind:value={row.item}
          />
        </div>
        <div class="row field-action" role="group" aria-label={t("editor.data.operations")}>
          {#each OPERATIONS as operation (operation)}
            <label class="check small">
              <input
                type="checkbox"
                checked={row.operations.includes(operation)}
                onchange={(event) => toggle(index, operation, event.currentTarget.checked)}
              />
              {label("operation", operation)}
            </label>
          {/each}
        </div>
        <button
          type="button"
          class="button small quiet field-action"
          aria-label={t("editor.data.remove", { item: row.item || String(index + 1) })}
          onclick={() => draft.data.splice(index, 1)}>{t("action.remove")}</button
        >
      </div>
    {/each}
    <p>
      <button
        type="button"
        class="button small"
        onclick={() => draft.data.push({ item: "", operations: [] })}
        >{t("editor.data.add")}</button
      >
    </p>
  </fieldset>

  <fieldset class="stack">
    <legend>{t("editor.field.deletion")}</legend>
    <p class="small muted">{t("editor.field.deletion_hint")}</p>
    {#each draft.deletion as row, index (index)}
      <div class="form-grid" data-testid="deletion-row">
        <div class="field">
          <label for={`decl-deletion-kind-${index}`}>{t("editor.deletion.kind")}</label>
          <select id={`decl-deletion-kind-${index}`} bind:value={row.kind}>
            {#each HOLDING_TARGET_KINDS as kind (kind)}
              <option value={kind}>{label("deletion.kind", kind)}</option>
            {/each}
          </select>
        </div>
        <div class="field">
          <label for={`decl-deletion-pattern-${index}`}>{t("editor.deletion.pattern")}</label>
          <input
            id={`decl-deletion-pattern-${index}`}
            class="mono"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder={row.kind === "host" ? "*.analytics.example.com" : "legacy-*"}
            aria-invalid={show && bad.has("deletion")}
            bind:value={row.pattern}
          />
        </div>
        <div class="field">
          <label for={`decl-deletion-how-${index}`}>{t("editor.deletion.how")}</label>
          <select id={`decl-deletion-how-${index}`} bind:value={row.how}>
            {#each DELETION_METHODS as how (how)}
              <option value={how}>{label("deletion.how", how)}</option>
            {/each}
          </select>
        </div>
        <div class="field">
          <label for={`decl-deletion-text-${index}`}
            >{row.how === "user" ? t("editor.deletion.guidance") : t("editor.deletion.instructions")}</label
          >
          <input
            id={`decl-deletion-text-${index}`}
            type="text"
            autocomplete="off"
            aria-invalid={show && bad.has("deletion")}
            bind:value={row.text}
          />
        </div>
        {#if row.how === "user"}
          <div class="field">
            <label for={`decl-deletion-link-${index}`}>{t("editor.deletion.link")}</label>
            <input
              id={`decl-deletion-link-${index}`}
              type="url"
              autocomplete="off"
              placeholder="https://"
              aria-invalid={show && bad.has("deletion")}
              bind:value={row.link}
            />
          </div>
        {/if}
        <div class="field-action">
          <button
            type="button"
            class="button small quiet"
            aria-label={t("editor.deletion.remove", { target: row.pattern || String(index + 1) })}
            onclick={() => draft.deletion.splice(index, 1)}>{t("action.remove")}</button
          >
        </div>
      </div>
    {/each}
    <p>
      <button
        type="button"
        class="button small"
        onclick={() =>
          draft.deletion.push({ kind: "host", pattern: "", how: "manual", text: "", link: "" })}
        >{t("editor.deletion.add")}</button
      >
    </p>
  </fieldset>

  <div class="field">
    <label for="decl-text">{t("editor.field.text")}</label>
    <textarea
      id="decl-text"
      rows="8"
      aria-invalid={show && textIssue}
      aria-describedby="decl-text-hint"
      bind:value={draft.text}></textarea>
    <span class="hint" id="decl-text-hint">{t("editor.field.text_hint")}</span>
  </div>

  {#if show && located.length > 0}
    <div class="notice danger" role="alert" data-testid="declaration-issues">
      <div class="grow stack tight">
        <strong>{t("editor.issues", { count: located.length })}</strong>
        <ul class="small">
          {#each located as issue, index (index)}
            <li>
              {t("editor.line", { line: issue.line })}{#if issue.field}{" "}(<code
                  >{issue.field}</code
                >){/if}: {issue.message}
            </li>
          {/each}
        </ul>
      </div>
    </div>
  {:else if show}
    <p class="notice ok" role="status">{t("editor.declaration_valid")}</p>
  {/if}

  <div class="row">
    <button type="submit" class="button primary" disabled={!candidate.result.ok}
      >{original === null ? t("editor.add_apply") : t("editor.edit_apply")}</button
    >
    <button type="button" class="button" onclick={oncancel}>{t("action.cancel")}</button>
  </div>
</form>
