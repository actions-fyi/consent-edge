<script lang="ts">
  /**
   * Adds what a finding found to a declaration of a policy written in this dashboard: the
   * pattern goes into the declaration's cookie, storage, script or host patterns, the revision
   * is raised where the change needs it, and the result is handed in as a new version for the
   * privacy contact to approve.
   */
  import Problem from "../../shared/components/Problem.svelte";
  import { label, t } from "../../shared/i18n/locale.svelte.ts";
  import type { FindingRecord, PolicyVersionSummary } from "../api.ts";
  import { api } from "../app.svelte.ts";
  import { editBase, FINDING_ATTRIBUTE, findingName, suggestedPattern } from "../findings.ts";
  import { addPattern, fixRevisions } from "../policy-editor.ts";

  interface Props {
    finding: FindingRecord;
    /** The versions of the finding's site, newest first. */
    versions: readonly PolicyVersionSummary[];
    /** Called with the number of the version that now holds the pattern. */
    onadded: (number: number) => void;
    oncancel: () => void;
  }
  let { finding, versions, onadded, oncancel }: Props = $props();

  const base = $derived(editBase(versions));
  const declarations = $derived(base?.version.declarations ?? []);
  const attribute = $derived(FINDING_ATTRIBUTE[finding.kind]);

  // The panel is created anew for each finding, so the first values are the only ones.
  // svelte-ignore state_referenced_locally
  let pattern = $state(suggestedPattern(finding));
  let declaration = $state("");
  let busy = $state(false);
  let error = $state<unknown>(undefined);
  let issues = $state<string[]>([]);

  async function add(): Promise<void> {
    if (!base || declaration === "") return;
    busy = true;
    error = undefined;
    issues = [];
    try {
      const inForce = versions.find((entry) => entry.version.state === "in_force");
      const [from, current] = await Promise.all([
        api.version(finding.app, base.version.number),
        inForce ? api.version(finding.app, inForce.version.number) : null,
      ]);
      const changed = addPattern(from.content, declaration, attribute, pattern);
      if (!changed.ok) {
        issues = changed.issues.map((issue) => issue.message);
        return;
      }
      const content = await fixRevisions(current?.content ?? null, changed.content);
      const answer = await api.author(finding.app, content);
      if (answer.status === "invalid") issues = answer.issues.map((issue) => issue.message);
      else onadded(answer.version.number);
    } catch (caught) {
      error = caught;
    } finally {
      busy = false;
    }
  }
</script>

<form
  class="card stack"
  data-testid="add-to-declaration"
  aria-labelledby="add-title"
  onsubmit={(event) => {
    event.preventDefault();
    void add();
  }}
>
  <h3 id="add-title">
    {t("findings.add.title", { name: findingName(finding), app: finding.app })}
  </h3>
  {#if !base}
    <p class="muted">{t("findings.add.no_policy")}</p>
  {:else}
    <p class="small muted prose">
      {t("findings.add.text", { number: base.version.number })}
    </p>
    <div class="form-grid">
      <div class="field">
        <label for="add-declaration">{t("findings.add.declaration")}</label>
        <select id="add-declaration" required bind:value={declaration}>
          <option value="">{t("form.choose")}</option>
          {#each declarations as entry (entry.id)}
            <option value={entry.id}
              >{entry.id} ({entry.optional
                ? t("editor.optional.true")
                : t("editor.optional.false")})</option
            >
          {/each}
        </select>
      </div>
      <div class="field">
        <label for="add-pattern"
          >{t("findings.add.pattern", { attribute: label("findings.attribute", attribute) })}</label
        >
        <input
          id="add-pattern"
          class="mono"
          type="text"
          autocomplete="off"
          spellcheck="false"
          required
          aria-describedby="add-pattern-hint"
          bind:value={pattern}
        />
        <span class="hint" id="add-pattern-hint">{t(`findings.add.hint.${finding.kind}`)}</span>
      </div>
    </div>
    {#if issues.length > 0}
      <div class="notice danger" role="alert">
        <ul class="small">
          {#each issues as issue (issue)}<li>{issue}</li>{/each}
        </ul>
      </div>
    {/if}
    {#if error !== undefined}<Problem {error} />{/if}
  {/if}
  <div class="row">
    {#if base}
      <button type="submit" class="button primary" disabled={busy || declaration === ""}
        >{t("findings.add.action")}</button
      >
    {/if}
    <button type="button" class="button" onclick={oncancel}>{t("action.cancel")}</button>
  </div>
</form>
