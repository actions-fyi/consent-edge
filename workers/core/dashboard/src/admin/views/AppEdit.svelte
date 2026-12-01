<script lang="ts">
  /**
   * Registers a site or changes it: where the app publishes its keys and listens, the origin of
   * its middleware, how long a consent lasts and from when the party is asked again, the mode of
   * the Content-Security-Policy, the
   * regional rules with their sources and review status, and the values and contact of its own.
   */
  import { CSP_MODES } from "@consentedge/schema";
  import Confirm from "../../shared/components/Confirm.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { label, locale, t } from "../../shared/i18n/locale.svelte.ts";
  import { formatDuration } from "../../shared/lib/duration.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import type { AppDetail } from "../api.ts";
  import { api, router, setup } from "../app.svelte.ts";
  import {
    appDraft,
    appInput,
    emptyAppDraft,
    isContactIdentity,
    periodsIssue,
    type AppDraft,
  } from "../app-form.ts";
  import VariableRows from "../components/VariableRows.svelte";
  import { reviewTone } from "../tones.ts";

  /** The slug of the site to change; null to register a new one. */
  let { app }: { app: string | null } = $props();

  let draft = $state<AppDraft>(emptyAppDraft());
  let detail = $state<AppDetail | null>(null);
  // The view is created anew for each app, so the first value is the only one.
  // svelte-ignore state_referenced_locally
  let loading = $state(app !== null);
  let saving = $state(false);
  let saved = $state(false);
  let error = $state<unknown>(undefined);
  let removing = $state(false);

  const rules = resource(() => api.regionRules());

  $effect(() => {
    if (app === null) return;
    void (async () => {
      try {
        detail = await api.app(app);
        draft = appDraft(detail.app);
      } catch (caught) {
        error = caught;
      } finally {
        loading = false;
      }
    })();
  });

  /** Once a contact is named, only that person changes what decides approval. */
  const contact = $derived(detail?.privacyContact ?? setup.value?.settings.privacyContact ?? null);
  const locked = $derived(
    contact !== null &&
      setup.value !== undefined &&
      !isContactIdentity(contact, setup.value.identity),
  );

  const periods = $derived(periodsIssue(draft));

  function toggleRule(id: string, chosen: boolean): void {
    draft.regionRules = chosen
      ? [...new Set([...draft.regionRules, id])]
      : draft.regionRules.filter((entry) => entry !== id);
  }

  async function save(): Promise<void> {
    saving = true;
    saved = false;
    error = undefined;
    try {
      const id = draft.id.trim();
      await api.saveApp(id, appInput(draft));
      if (app === null) {
        router.navigate(`/apps/${encodeURIComponent(id)}`);
      } else {
        detail = await api.app(id);
        saved = true;
      }
    } catch (caught) {
      error = caught;
    } finally {
      saving = false;
    }
  }

  async function remove(): Promise<void> {
    if (app === null) return;
    await api.deleteApp(app);
    router.navigate("/apps");
  }
</script>

<PageHead title={app === null ? t("apps.new") : t("apps.edit_named", { app })}>
  {#snippet actions()}
    <a class="button quiet" href={router.href("/apps")}>{t("apps.back")}</a>
  {/snippet}
</PageHead>

{#if loading}
  <p class="muted" role="status">{t("state.loading")}</p>
{:else}
  {#if detail}
    <section class="card stack" aria-labelledby="app-policy">
      <h2 id="app-policy">{t("apps.policy")}</h2>
      <dl class="facts">
        <dt>{t("apps.policy_in_force")}</dt>
        <dd data-testid="app-in-force">
          {#if detail.policy.inForce === null}
            {t("apps.policy_none")}
          {:else}
            <a
              href={router.href(`/policy/${encodeURIComponent(detail.app.id)}/${detail.policy.inForce}`)}
              >{t("policy.version_n", { number: detail.policy.inForce })}</a
            >
          {/if}
        </dd>
        <dt>{t("apps.policy_pending")}</dt>
        <dd>
          {#if detail.policy.pending === null}
            {t("apps.policy_none")}
          {:else}
            <a
              href={router.href(`/policy/${encodeURIComponent(detail.app.id)}/${detail.policy.pending}`)}
              >{t("policy.version_n", { number: detail.policy.pending })}</a
            >
            <span class="badge warn">{label("policy.state", "pending")}</span>
          {/if}
        </dd>
        <dt>{t("setup.contact.label")}</dt>
        <dd>{detail.privacyContact ?? t("policy.decide_no_contact")}</dd>
      </dl>
      <div class="row">
        <a class="button small" href={router.href(`/policy/${encodeURIComponent(detail.app.id)}`)}
          >{t("apps.policy_versions")}</a
        >
        <a
          class="button small"
          href={router.href(`/policy/${encodeURIComponent(detail.app.id)}/edit`)}
          >{t("apps.policy_write")}</a
        >
      </div>
    </section>
  {/if}

  <form
    class="stack loose"
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <section class="card stack" aria-labelledby="app-identity">
      <h2 id="app-identity">{t("apps.section.identity")}</h2>
      <div class="form-grid">
        <div class="field">
          <label for="app-id">{t("apps.id")}</label>
          <input
            id="app-id"
            type="text"
            autocomplete="off"
            spellcheck="false"
            required
            readonly={app !== null}
            pattern="[a-z0-9]([a-z0-9\-]*[a-z0-9])?"
            aria-describedby="app-id-hint"
            bind:value={draft.id}
          />
          <span class="hint" id="app-id-hint">{t("apps.id_hint")}</span>
        </div>
        <div class="field">
          <label for="app-jwks">{t("apps.jwks")}</label>
          <input
            id="app-jwks"
            type="url"
            autocomplete="off"
            required
            aria-describedby="app-jwks-hint"
            bind:value={draft.jwksUrl}
          />
          <span class="hint" id="app-jwks-hint">{t("apps.jwks_hint")}</span>
        </div>
        <div class="field">
          <label for="app-base">{t("apps.base")}</label>
          <input
            id="app-base"
            type="url"
            autocomplete="off"
            aria-describedby="app-base-hint"
            bind:value={draft.baseUrl}
          />
          <span class="hint" id="app-base-hint">{t("apps.base_hint")}</span>
        </div>
      </div>
    </section>

    <section class="card stack" aria-labelledby="app-gate">
      <h2 id="app-gate">{t("apps.section.gate")}</h2>
      <div class="form-grid">
        <div class="field">
          <label for="app-origin">{t("apps.gate")}</label>
          <input
            id="app-origin"
            type="url"
            autocomplete="off"
            placeholder="https://www.example.org"
            aria-describedby="app-origin-hint"
            bind:value={draft.gateOrigin}
          />
          <span class="hint" id="app-origin-hint">{t("apps.gate_hint")}</span>
        </div>
        <div class="field">
          <label for="app-validity">{t("apps.validity")}</label>
          <input
            id="app-validity"
            class="mono"
            type="text"
            autocomplete="off"
            spellcheck="false"
            pattern="P.+"
            aria-describedby="app-validity-hint"
            bind:value={draft.validity}
          />
          <span class="hint" id="app-validity-hint"
            >{t("apps.validity_hint", { words: formatDuration(locale(), draft.validity) })}</span
          >
        </div>
        <div class="field">
          <label for="app-ask-again">{t("apps.ask_again")}</label>
          <input
            id="app-ask-again"
            class="mono"
            type="text"
            autocomplete="off"
            spellcheck="false"
            pattern="P.+"
            aria-invalid={periods !== null}
            aria-describedby="app-ask-again-hint"
            bind:value={draft.askAgainLead}
          />
          <span class="hint" id="app-ask-again-hint"
            >{t("apps.ask_again_hint", {
              words: formatDuration(locale(), draft.askAgainLead),
            })}</span
          >
          {#if periods === "too_long"}
            <p class="small notice danger" role="alert" data-testid="periods-issue">
              {t("apps.ask_again_too_long")}
            </p>
          {/if}
        </div>
        <div class="field">
          <label for="app-csp">{t("apps.csp")}</label>
          <select id="app-csp" aria-describedby="app-csp-hint" bind:value={draft.cspMode}>
            {#each CSP_MODES as mode (mode)}
              <option value={mode}>{label("csp", mode)}</option>
            {/each}
          </select>
          <span class="hint" id="app-csp-hint">{t(`csp.${draft.cspMode}.meaning`)}</span>
        </div>
      </div>
    </section>

    <section class="card stack" aria-labelledby="app-rules">
      <h2 id="app-rules">{t("apps.rules")}</h2>
      <p class="prose muted">{t("apps.rules_text")}</p>
      <div class="row" role="radiogroup" aria-labelledby="app-rules">
        <label class="check">
          <input type="radio" name="rules" checked={draft.allRules} onchange={() => (draft.allRules = true)} />
          {t("apps.rules_use_all")}
        </label>
        <label class="check">
          <input
            type="radio"
            name="rules"
            checked={!draft.allRules}
            onchange={() => (draft.allRules = false)}
          />
          {t("apps.rules_use_chosen")}
        </label>
      </div>
      {#if rules.value}
        <div class="scroll-x">
          <table class="compact" data-testid="region-rules">
            <thead>
              <tr>
                <th scope="col">{t("apps.rule")}</th>
                <th scope="col">{t("apps.rule_places")}</th>
                <th scope="col">{t("apps.rule_gpc")}</th>
                <th scope="col">{t("apps.rule_review")}</th>
                <th scope="col">{t("apps.rule_sources")}</th>
              </tr>
            </thead>
            <tbody>
              {#each rules.value.rules as rule (rule.id)}
                <tr>
                  <th scope="row">
                    <label class="check">
                      <input
                        type="checkbox"
                        disabled={draft.allRules}
                        checked={draft.allRules || draft.regionRules.includes(rule.id)}
                        onchange={(event) => toggleRule(rule.id, event.currentTarget.checked)}
                      />
                      <code>{rule.id}</code>
                    </label>
                    {#if rule.fallback}<span class="badge">{t("apps.rule_fallback")}</span>{/if}
                    {#if rule.default}<span class="badge">{t("apps.rule_default")}</span>{/if}
                  </th>
                  <td class="small places">
                    {[...rule.countries, ...rule.regions].join(", ") || "–"}
                  </td>
                  <td class="small">
                    {rule.gpc.map((category) => label("category", category)).join(", ") || "–"}
                  </td>
                  <td class="small">
                    <span class={["badge", reviewTone(rule.review.status)]}
                      >{label("review", rule.review.status)}</span
                    >
                    {#if rule.review.reviewedOn}
                      <br />{t("apps.rule_reviewed_on", { date: rule.review.reviewedOn })}
                    {/if}
                    {#if rule.review.reviewBy}
                      <br />{t("apps.rule_review_by", { date: rule.review.reviewBy })}
                    {/if}
                  </td>
                  <td class="small">
                    {#if rule.review.sources.length === 0}
                      –
                    {:else}
                      <ul class="plain-list">
                        {#each rule.review.sources as source (source)}
                          <li>
                            <a href={source} rel="noopener noreferrer" target="_blank"
                              >{new URL(source).hostname}</a
                            >
                          </li>
                        {/each}
                      </ul>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <p class="small muted">
          {t("apps.rules_source", {
            package: rules.value.source.package,
            version: rules.value.source.version,
            license: rules.value.source.license,
          })}
        </p>
      {:else if rules.error !== undefined}
        <Problem error={rules.error} retry={() => void rules.reload()} />
      {/if}
    </section>

    <section class="card stack" aria-labelledby="app-approval">
      <h2 id="app-approval">{t("apps.section.approval")}</h2>
      {#if locked}
        <p class="notice warn" role="note">{t("apps.locked", { contact: contact ?? "" })}</p>
      {/if}
      <div class="field prose">
        <label for="app-contact">{t("apps.contact")}</label>
        <input
          id="app-contact"
          type="text"
          autocomplete="off"
          aria-describedby="app-contact-hint"
          bind:value={draft.privacyContact}
        />
        <span class="hint" id="app-contact-hint">{t("apps.contact_hint")}</span>
      </div>
      <fieldset class="stack">
        <legend>{t("apps.variables")}</legend>
        <p class="small muted prose">{t("apps.variables_text")}</p>
        <VariableRows bind:rows={draft.variables} prefix="app-var" />
      </fieldset>
    </section>

    {#if error !== undefined}<Problem {error} />{/if}
    {#if saved}<p class="notice ok" role="status">{t("apps.saved")}</p>{/if}

    <div class="row between">
      <div class="row">
        <button type="submit" class="button primary" disabled={saving}>{t("action.save")}</button>
        <a class="button" href={router.href("/apps")}>{t("action.cancel")}</a>
      </div>
      {#if app !== null}
        <button type="button" class="button danger" onclick={() => (removing = true)}
          >{t("apps.remove")}</button
        >
      {/if}
    </div>
  </form>

  <Confirm
    bind:open={removing}
    title={t("apps.remove_title", { app: app ?? "" })}
    confirm={t("apps.remove")}
    danger
    onconfirm={remove}
  >
    {t("apps.remove_text")}
  </Confirm>
{/if}
