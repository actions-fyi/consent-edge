<script lang="ts">
  /**
   * One policy version for review: what it is, why its change has the tier it has, its text
   * compared with the version it would replace, and how it would be served. Only the privacy
   * contact approves or rejects, and an approval names a value for every variable.
   */
  import { Tabs } from "bits-ui";
  import Confirm from "../../shared/components/Confirm.svelte";
  import DiffView from "../../shared/components/DiffView.svelte";
  import Loaded from "../../shared/components/Loaded.svelte";
  import Markdown from "../../shared/components/Markdown.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { dateTime, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { localInputToTimestamp, shortHash } from "../../shared/i18n/format.ts";
  import { diffSections } from "../../shared/lib/diff.ts";
  import { policySections } from "../../shared/lib/policy-diff.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import type { PolicyPreview } from "../api.ts";
  import { api, router } from "../app.svelte.ts";
  import Comparison from "../components/Comparison.svelte";
  import DeclarationFacts from "../components/DeclarationFacts.svelte";
  import { stateTone, tierTone } from "../tones.ts";

  let { app, number }: { app: string; number: number } = $props();

  // The view is created anew for each version, so the first values are the only ones.
  // svelte-ignore state_referenced_locally
  const version = resource(() => api.version(app, number));

  let approving = $state(false);
  let rejecting = $state(false);
  let showUnchanged = $state(false);
  let view = $state("changes");
  /** The values the approval names, by variable. Filled from the settings when the version loads. */
  let values = $state<Record<string, string>>({});
  let effective = $state("");
  let prefilled = false;

  $effect(() => {
    const detail = version.value;
    if (detail === undefined || prefilled) return;
    prefilled = true;
    values = Object.fromEntries(
      detail.variables.required.map((name) => [name, detail.variables.values[name] ?? ""]),
    );
  });

  const missing = $derived(
    (version.value?.variables.required ?? []).filter((name) => (values[name] ?? "").trim() === ""),
  );

  let country = $state("");
  let region = $state("");
  let preview = $state<PolicyPreview | null>(null);
  let previewError = $state<unknown>(undefined);

  async function loadPreview(): Promise<void> {
    previewError = undefined;
    try {
      preview = await api.preview(app, number, {
        ...(country.trim() === "" ? {} : { country: country.trim() }),
        ...(region.trim() === "" ? {} : { region: region.trim() }),
      });
    } catch (caught) {
      previewError = caught;
    }
  }

  async function approve(): Promise<void> {
    const effectiveAt = localInputToTimestamp(effective);
    await api.approve(app, number, {
      variables: Object.fromEntries(
        Object.entries(values).map(([name, value]) => [name, value.trim()]),
      ),
      ...(effectiveAt === undefined ? {} : { effectiveAt }),
    });
    await version.reload();
  }
  async function reject(): Promise<void> {
    await api.reject(app, number);
    await version.reload();
  }
</script>

<Loaded from={version}>
  {#snippet children(row)}
    {@const changes = diffSections(
      row.previous ? policySections(row.previous.content) : [],
      policySections(row.content),
    )}
    {@const comparison = row.current ?? row.comparison}
    {@const state = row.version.state}
    <PageHead title={t("policy.detail_title", { number: row.version.number, app: row.version.app })}>
      {#snippet actions()}
        <a
          class="button quiet"
          href={router.href(`/policy/${encodeURIComponent(row.version.app)}`)}
          >{t("policy.back")}</a
        >
      {/snippet}
    </PageHead>

    <section class="card stack" aria-labelledby="pv-facts">
      <h2 id="pv-facts" class="visually-hidden">{t("policy.facts")}</h2>
      <dl class="facts">
        <dt>{t("policy.state")}</dt>
        <dd>
          <span class={["badge", stateTone(state)]} data-testid="version-state"
            >{label("policy.state", state)}</span
          >
          {#if state === "approved" || state === "in_force"}
            <span class="small muted"
              >{t("policy.approved_by", {
                who: row.approvedBy ?? "–",
                when: dateTime(row.version.approvedAt),
              })}</span
            >
          {:else if state === "rejected"}
            <span class="small muted"
              >{t("policy.rejected_by", {
                who: row.rejectedBy ?? "–",
                when: dateTime(row.rejectedAt),
              })}</span
            >
          {:else if state === "superseded"}
            <span class="small muted"
              >{t("policy.superseded_at", { when: dateTime(row.supersededAt) })}</span
            >
          {/if}
        </dd>
        <dt>{t("policy.source")}</dt>
        <dd>
          {label("policy.source", row.version.source)}
          <span class="small muted">{t(`policy.source.${row.version.source}.meaning`)}</span>
        </dd>
        <dt>{t("policy.tier")}</dt>
        <dd>
          <span class={["badge", tierTone(row.version.tier)]} data-testid="version-tier"
            >{label("tier", row.version.tier)}</span
          >
          <span class="small muted">{t(`tier.${row.version.tier}.meaning`)}</span>
        </dd>
        <dt>{t("policy.created")}</dt>
        <dd>{dateTime(row.version.createdAt)}</dd>
        {#if row.version.effectiveAt}
          <dt>{t("policy.effective")}</dt>
          <dd>
            {dateTime(row.version.effectiveAt)}
            {#if row.inForceAt}
              <span class="small muted"
                >{t("policy.in_force_at", { when: dateTime(row.inForceAt) })}</span
              >
            {/if}
          </dd>
        {/if}
        <dt>{t("policy.locale")}</dt>
        <dd>{row.version.locale}</dd>
        <dt>{t("policy.root")}</dt>
        <dd><code title={row.version.root}>{shortHash(row.version.root, 16)}</code></dd>
        {#if row.version.variables && Object.keys(row.version.variables).length > 0}
          <dt>{t("policy.approved_values")}</dt>
          <dd>
            <ul class="plain-list small">
              {#each Object.entries(row.version.variables) as [name, value] (name)}
                <li><code>{name}</code> = {value}</li>
              {/each}
            </ul>
          </dd>
        {/if}
      </dl>
    </section>

    <section class="card stack" aria-labelledby="pv-reasons">
      <h2 id="pv-reasons">{t("policy.reasons")}</h2>
      <p class="small muted">
        {row.previous
          ? t("policy.compared_with", { number: row.previous.number })
          : t("policy.first_version")}
      </p>
      <Comparison {comparison} first={row.previous === null} />
    </section>

    <section class="card stack" aria-labelledby="pv-declarations">
      <h2 id="pv-declarations">{t("policy.declarations")}</h2>
      <p class="small muted prose">{t("policy.declarations_text")}</p>
      <DeclarationFacts declarations={row.version.declarations} />
    </section>

    <section class="card stack" aria-labelledby="pv-text">
      <h2 id="pv-text">{t("policy.text")}</h2>
      <Tabs.Root
        bind:value={
          () => view,
          (next) => {
            view = next;
            if (next === "served" && preview === null) void loadPreview();
          }
        }
      >
        <Tabs.List class="tabs-list" aria-label={t("policy.text")}>
          <Tabs.Trigger class="tab" value="changes">{t("policy.changes")}</Tabs.Trigger>
          <Tabs.Trigger class="tab" value="served">{t("policy.as_served")}</Tabs.Trigger>
          <Tabs.Trigger class="tab" value="source">{t("policy.source_text")}</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="changes" class="tab-panel stack">
          {#if row.previous}
            <label class="check small">
              <input type="checkbox" bind:checked={showUnchanged} />
              {t("policy.show_unchanged")}
            </label>
          {/if}
          <DiffView {changes} showUnchanged={showUnchanged || !row.previous} />
        </Tabs.Content>
        <Tabs.Content value="served" class="tab-panel stack">
          <form
            class="row"
            onsubmit={(event) => {
              event.preventDefault();
              void loadPreview();
            }}
          >
            <div class="field narrow">
              <label for="pv-country">{t("policy.preview_country")}</label>
              <input
                id="pv-country"
                type="text"
                autocomplete="off"
                maxlength="2"
                placeholder="DE"
                bind:value={country}
              />
            </div>
            <div class="field narrow">
              <label for="pv-region">{t("policy.preview_region")}</label>
              <input
                id="pv-region"
                type="text"
                autocomplete="off"
                maxlength="6"
                placeholder="CA"
                bind:value={region}
              />
            </div>
            <button type="submit" class="button field-action">{t("policy.preview_show")}</button>
          </form>
          {#if previewError !== undefined}<Problem error={previewError} />{/if}
          {#if preview}
            <p class="small muted">
              {t("policy.preview_rule", {
                place: preview.jurisdiction.region ?? preview.jurisdiction.country ?? "–",
                rule: preview.jurisdiction.rule ?? "–",
              })}
            </p>
            {#if preview.ok}
              <div class="served" data-testid="served-text">
                <Markdown text={preview.markdown} level={3} />
              </div>
            {:else}
              <p class="notice warn" role="status">
                {t("policy.preview_missing")}
                {#each preview.missing as name, index (name)}{index > 0 ? ", " : " "}<code
                    >{name}</code
                  >{/each}
              </p>
            {/if}
          {/if}
        </Tabs.Content>
        <Tabs.Content value="source" class="tab-panel">
          <pre class="source" data-testid="source-text">{row.content}</pre>
        </Tabs.Content>
      </Tabs.Root>
    </section>

    {#if state === "pending"}
      <section class="card stack" aria-labelledby="pv-decide">
        <h2 id="pv-decide">{t("policy.decide")}</h2>
        <p class="prose" id="pv-decide-who">
          {row.mayDecide ? t("policy.decide_text") : t("policy.decide_not_contact")}
        </p>
        {#if row.variables.required.length > 0}
          <fieldset class="stack" disabled={!row.mayDecide}>
            <legend>{t("policy.variables")}</legend>
            <p class="small muted prose">{t("policy.variables_text")}</p>
            <div class="form-grid">
              {#each row.variables.required as name (name)}
                <div class="field">
                  <label for={`pv-var-${name}`}><code>{name}</code></label>
                  <input
                    id={`pv-var-${name}`}
                    type="text"
                    autocomplete="off"
                    required
                    aria-invalid={(values[name] ?? "").trim() === ""}
                    bind:value={values[name]}
                  />
                </div>
              {/each}
            </div>
          </fieldset>
        {/if}
        <div class="field narrow">
          <label for="pv-effective">{t("policy.effective")}</label>
          <input
            id="pv-effective"
            type="datetime-local"
            disabled={!row.mayDecide}
            aria-describedby="pv-effective-hint"
            bind:value={effective}
          />
          <span class="hint" id="pv-effective-hint">{t("policy.effective_hint")}</span>
        </div>
        {#if comparison.errors.length > 0}
          <p class="notice danger" role="note">{t("policy.cannot_approve")}</p>
        {:else if missing.length > 0 && row.mayDecide}
          <p class="notice warn" role="note" data-testid="missing-variables">
            {t("policy.variables_missing")}
          </p>
        {/if}
        <div class="row">
          <button
            type="button"
            class="button primary"
            disabled={!row.mayDecide || missing.length > 0 || comparison.errors.length > 0}
            aria-describedby="pv-decide-who"
            onclick={() => (approving = true)}>{t("policy.approve")}</button
          >
          <button
            type="button"
            class="button danger"
            disabled={!row.mayDecide}
            aria-describedby="pv-decide-who"
            onclick={() => (rejecting = true)}>{t("policy.reject")}</button
          >
        </div>
      </section>
    {:else if state === "approved"}
      <section class="card stack" aria-labelledby="pv-take-back">
        <h2 id="pv-take-back">{t("policy.take_back_title")}</h2>
        <p class="prose">{t("policy.take_back_text")}</p>
        <div class="row">
          <button
            type="button"
            class="button danger"
            disabled={!row.mayDecide}
            onclick={() => (rejecting = true)}>{t("policy.take_back")}</button
          >
        </div>
      </section>
    {/if}

    <Confirm
      bind:open={approving}
      title={t("policy.approve_title")}
      confirm={t("policy.approve")}
      onconfirm={approve}
    >
      {localInputToTimestamp(effective) === undefined
        ? t("policy.approve_text_now")
        : t("policy.approve_text", { when: dateTime(localInputToTimestamp(effective)) })}
    </Confirm>
    <Confirm
      bind:open={rejecting}
      title={t("policy.reject_title")}
      confirm={t("policy.reject")}
      danger
      onconfirm={reject}
    >
      {t("policy.reject_text")}
    </Confirm>
  {/snippet}
</Loaded>
