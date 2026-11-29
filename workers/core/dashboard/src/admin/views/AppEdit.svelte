<script lang="ts">
  /** Registers an app or changes its endpoints and CI trust rules. */
  import Confirm from "../../shared/components/Confirm.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { t } from "../../shared/i18n/locale.svelte.ts";
  import { api, router } from "../app.svelte.ts";
  import { appInput, type AppDraft } from "../app-form.ts";

  /** The slug of the app to change; null to register a new one. */
  let { app }: { app: string | null } = $props();

  let draft = $state<AppDraft>({ id: "", jwksUrl: "", baseUrl: "", ciTrust: [] });
  // The view is created anew for each app, so the first value is the only one.
  // svelte-ignore state_referenced_locally
  let loading = $state(app !== null);
  let saving = $state(false);
  let error = $state<unknown>(undefined);
  let removing = $state(false);

  $effect(() => {
    if (app === null) return;
    void (async () => {
      try {
        const found = (await api.apps()).find((candidate) => candidate.id === app);
        if (found) {
          draft = {
            id: found.id,
            jwksUrl: found.jwksUrl,
            baseUrl: found.baseUrl ?? "",
            ciTrust: found.ciTrust.map((rule) => ({
              repository: rule.repository,
              ref: rule.ref,
              environment: rule.environment ?? "",
            })),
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
      await api.saveApp(draft.id.trim(), appInput(draft));
      router.navigate("/apps");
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

<PageHead title={app === null ? t("apps.new") : t("apps.edit_named", { app })} />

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
    <div class="form-grid">
      <div class="field">
        <label for="app-id">{t("apps.id")}</label>
        <input
          id="app-id"
          type="text"
          autocomplete="off"
          required
          readonly={app !== null}
          pattern="[a-z0-9]([a-z0-9-]*[a-z0-9])?"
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

    <fieldset class="stack">
      <legend>{t("apps.trust")}</legend>
      <p class="small muted prose">{t("apps.trust_text")}</p>
      {#each draft.ciTrust as rule, index (index)}
        <div class="row top" data-testid="trust-rule">
          <div class="field grow">
            <label for={`trust-repo-${index}`}>{t("apps.trust_repository")}</label>
            <input
              id={`trust-repo-${index}`}
              type="text"
              autocomplete="off"
              required
              placeholder="owner/name"
              bind:value={rule.repository}
            />
          </div>
          <div class="field grow">
            <label for={`trust-ref-${index}`}>{t("apps.trust_ref")}</label>
            <input
              id={`trust-ref-${index}`}
              type="text"
              autocomplete="off"
              required
              placeholder="refs/heads/main"
              bind:value={rule.ref}
            />
          </div>
          <div class="field grow">
            <label for={`trust-env-${index}`}>{t("apps.trust_environment")}</label>
            <input
              id={`trust-env-${index}`}
              type="text"
              autocomplete="off"
              bind:value={rule.environment}
            />
          </div>
          <button
            type="button"
            class="button small quiet"
            aria-label={t("apps.trust_remove", { number: index + 1 })}
            onclick={() => draft.ciTrust.splice(index, 1)}>{t("action.remove")}</button
          >
        </div>
      {/each}
      <p>
        <button
          type="button"
          class="button small"
          onclick={() =>
            draft.ciTrust.push({ repository: "", ref: "refs/heads/main", environment: "" })}
          >{t("apps.trust_add")}</button
        >
      </p>
    </fieldset>

    {#if error !== undefined}<Problem {error} />{/if}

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
