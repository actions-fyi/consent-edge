<script lang="ts">
  /**
   * The deployer's own sections and where they go, and the step that turns a change of them into
   * pending policy versions.
   */
  import { TIERS, type Tier } from "@consentedge/schema";
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { label, t } from "../../shared/i18n/locale.svelte.ts";
  import { localInputToTimestamp } from "../../shared/i18n/format.ts";
  import { plainText, parseMarkdown } from "../../shared/lib/markdown.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { api, router } from "../app.svelte.ts";

  const sections = resource(() => api.sections());
  const apps = resource(() => api.apps());

  let app = $state("");
  let tier = $state<Tier>("editorial");
  let effectiveAt = $state("");
  let assembling = $state(false);
  let created = $state<number | null>(null);
  let error = $state<unknown>(undefined);

  const excerpt = (text: string): string => {
    const first = parseMarkdown(text)[0];
    const line =
      first === undefined
        ? ""
        : first.type === "list"
          ? plainText(first.items[0] ?? [])
          : plainText(first.children);
    return line.length > 90 ? `${line.slice(0, 90)}…` : line;
  };

  async function assemble(): Promise<void> {
    assembling = true;
    error = undefined;
    created = null;
    try {
      created = (await api.assemble(app, tier, localInputToTimestamp(effectiveAt))).length;
    } catch (caught) {
      error = caught;
    } finally {
      assembling = false;
    }
  }
</script>

<PageHead title={t("sections.title")} lead={t("sections.lead")}>
  {#snippet actions()}
    <a class="button primary" href={router.href("/sections/new")}>{t("sections.new")}</a>
  {/snippet}
</PageHead>

<Loaded from={sections}>
  {#snippet children(list)}
    {#if list.length === 0}
      <p class="card muted">{t("sections.none")}</p>
    {:else}
      <div class="card flush scroll-x">
        <table>
          <thead>
            <tr>
              <th scope="col">{t("sections.text")}</th>
              <th scope="col">{t("sections.document")}</th>
              <th scope="col">{t("sections.scope")}</th>
              <th scope="col">{t("sections.position")}</th>
              <th scope="col">{t("sections.variables")}</th>
            </tr>
          </thead>
          <tbody>
            {#each list as section (section.id)}
              <tr>
                <th scope="row">
                  <a href={router.href(`/sections/${encodeURIComponent(section.id)}`)}
                    >{excerpt(section.text) || t("sections.untitled")}</a
                  >
                </th>
                <td>{label("document", section.document)}</td>
                <td class="small">
                  {section.app ?? t("sections.every_app")} ·
                  {section.locale ?? t("sections.every_locale")} ·
                  {section.regions?.join(", ") ?? t("sections.every_region")}
                </td>
                <td class="nowrap">{label("sections.position", section.position)} ({section.sort})</td
                >
                <td class="small mono">{section.variables.join(", ") || "–"}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/snippet}
</Loaded>

<form
  class="card stack"
  aria-labelledby="assemble-title"
  onsubmit={(event) => {
    event.preventDefault();
    void assemble();
  }}
>
  <h2 id="assemble-title">{t("sections.assemble.title")}</h2>
  <p class="prose muted">{t("sections.assemble.text")}</p>
  <div class="form-grid">
    <div class="field">
      <label for="assemble-app">{t("policy.app")}</label>
      <select id="assemble-app" required bind:value={app}>
        <option value="" disabled>{t("form.choose")}</option>
        {#each apps.value ?? [] as candidate (candidate.id)}
          <option value={candidate.id}>{candidate.id}</option>
        {/each}
      </select>
    </div>
    <div class="field">
      <label for="assemble-tier">{t("policy.tier")}</label>
      <select id="assemble-tier" bind:value={tier} aria-describedby="assemble-tier-hint">
        {#each TIERS as name (name)}
          <option value={name}>{label("tier", name)}</option>
        {/each}
      </select>
      <span class="hint" id="assemble-tier-hint">{t(`tier.${tier}.meaning`)}</span>
    </div>
    <div class="field">
      <label for="assemble-when">{t("policy.effective")}</label>
      <input
        id="assemble-when"
        type="datetime-local"
        bind:value={effectiveAt}
        aria-describedby="assemble-when-hint"
      />
      <span class="hint" id="assemble-when-hint">{t("sections.assemble.when_hint")}</span>
    </div>
  </div>
  {#if error !== undefined}<Problem {error} />{/if}
  {#if created !== null}
    <div class="notice ok" role="status">
      <span class="grow">{t("sections.assemble.created", { count: created })}</span>
      <a class="button small" href={router.href("/policy")}>{t("overview.pending.link")}</a>
    </div>
  {/if}
  <div>
    <button type="submit" class="button" disabled={assembling || app === ""}
      >{t("sections.assemble.action")}</button
    >
  </div>
</form>
