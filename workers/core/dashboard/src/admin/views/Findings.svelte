<script lang="ts">
  /**
   * What the middleware reported (protocol §12): cookies, storage keys, scripts and hosts that
   * the declarations do not allow, drift between what an app did and what its route map says,
   * and Content-Security-Policy violations. A finding of a site whose policy is written here can
   * be added to a declaration; for an app that owns its policy the change belongs in the app's
   * own `PRIVACY.md`.
   */
  import { DRIFT_KINDS, FINDING_KINDS } from "@consentedge/schema";
  import { Tabs } from "bits-ui";
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { date, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import type { FindingRecord, PolicyVersionSummary } from "../api.ts";
  import { api, router } from "../app.svelte.ts";
  import AddToDeclaration from "../components/AddToDeclaration.svelte";
  import { findingName, siteKind, type SiteKind } from "../findings.ts";
  import { decisionTone } from "../tones.ts";

  let tab = $state("findings");
  let filter = $state({ app: "", kind: "", decision: "", drift: "" });

  /** Every site with its versions: who writes its policy decides what can be done here. */
  const sites = resource(async () => {
    const apps = await api.apps();
    const lists = await Promise.all(apps.map((app) => api.versions(app.id)));
    return new Map<string, PolicyVersionSummary[]>(
      apps.map((app, index) => [app.id, lists[index] ?? []]),
    );
  });
  const findings = resource(() =>
    api.findings({ app: filter.app, kind: filter.kind, decision: filter.decision }),
  );
  const drift = resource(() => api.drift({ app: filter.app, kind: filter.drift }));
  const violations = resource(() => api.cspViolations({ app: filter.app }));

  const kindOf = (app: string): SiteKind => siteKind(sites.value?.get(app) ?? []);

  let adding = $state<FindingRecord | null>(null);
  let added = $state<{ app: string; number: number } | null>(null);
  let error = $state<unknown>(undefined);

  function reload(): void {
    void findings.reload();
    void drift.reload();
    void violations.reload();
  }

  async function dismiss(kind: "finding" | "drift", key: string): Promise<void> {
    error = undefined;
    try {
      if (kind === "finding") {
        await api.deleteFinding(key);
        await findings.reload();
      } else {
        await api.deleteDrift(key);
        await drift.reload();
      }
    } catch (caught) {
      error = caught;
    }
  }

  const seen = (row: { count: number; firstSeenAt: string; lastSeenAt: string }): string =>
    t("findings.seen", { count: row.count, first: date(row.firstSeenAt), last: date(row.lastSeenAt) });
</script>

<PageHead title={t("findings.title")} lead={t("findings.lead")} />

<form class="card row" aria-label={t("records.filter")} onsubmit={(event) => event.preventDefault()}>
  <div class="field">
    <label for="fi-app">{t("policy.app")}</label>
    <select id="fi-app" bind:value={filter.app} onchange={reload}>
      <option value="">{t("form.any")}</option>
      {#each [...(sites.value?.keys() ?? [])] as app (app)}
        <option value={app}>{app}</option>
      {/each}
    </select>
  </div>
  {#if tab === "findings"}
    <div class="field">
      <label for="fi-kind">{t("findings.kind")}</label>
      <select id="fi-kind" bind:value={filter.kind} onchange={reload}>
        <option value="">{t("form.any")}</option>
        {#each FINDING_KINDS as kind (kind)}
          <option value={kind}>{label("finding.kind", kind)}</option>
        {/each}
      </select>
    </div>
    <div class="field">
      <label for="fi-decision">{t("findings.decision")}</label>
      <select id="fi-decision" bind:value={filter.decision} onchange={reload}>
        <option value="">{t("form.any")}</option>
        <option value="unknown">{label("finding.decision", "unknown")}</option>
        <option value="blocked">{label("finding.decision", "blocked")}</option>
        <option value="outside_zone">{label("finding.decision", "outside_zone")}</option>
      </select>
    </div>
  {:else if tab === "drift"}
    <div class="field">
      <label for="fi-drift">{t("findings.kind")}</label>
      <select id="fi-drift" bind:value={filter.drift} onchange={reload}>
        <option value="">{t("form.any")}</option>
        {#each DRIFT_KINDS as kind (kind)}
          <option value={kind}>{label("drift.kind", kind)}</option>
        {/each}
      </select>
    </div>
  {/if}
</form>

{#if error !== undefined}<Problem {error} />{/if}
{#if added}
  <div class="notice ok" role="status" data-testid="finding-added">
    <span class="grow">{t("findings.add.done", { number: added.number, app: added.app })}</span>
    <a
      class="button small"
      href={router.href(`/policy/${encodeURIComponent(added.app)}/${added.number}`)}
      >{t("editor.open_version")}</a
    >
  </div>
{/if}

<Tabs.Root bind:value={tab}>
  <Tabs.List class="tabs-list" aria-label={t("findings.title")}>
    <Tabs.Trigger class="tab" value="findings">{t("findings.tab.findings")}</Tabs.Trigger>
    <Tabs.Trigger class="tab" value="drift">{t("findings.tab.drift")}</Tabs.Trigger>
    <Tabs.Trigger class="tab" value="csp">{t("findings.tab.csp")}</Tabs.Trigger>
  </Tabs.List>

  <Tabs.Content value="findings" class="tab-panel stack">
    <p class="small muted prose">{t("findings.findings_text")}</p>
    <Loaded from={findings}>
      {#snippet children(rows)}
        {#if rows.length === 0}
          <p class="card muted">{t("findings.none")}</p>
        {:else}
          <div class="card flush scroll-x">
            <table data-testid="findings">
              <thead>
                <tr>
                  <th scope="col">{t("findings.what")}</th>
                  <th scope="col">{t("findings.decision")}</th>
                  <th scope="col">{t("findings.where")}</th>
                  <th scope="col">{t("findings.seen_head")}</th>
                  <th scope="col">{t("findings.todo")}</th>
                </tr>
              </thead>
              <tbody>
                {#each rows as row (row.key)}
                  {@const site = kindOf(row.app)}
                  <tr data-kind={row.kind} data-decision={row.decision}>
                    <th scope="row">
                      <span class="badge">{label("finding.kind", row.kind)}</span><br />
                      <code class="break">{findingName(row)}</code>
                      <br /><span class="small muted">{t("findings.site", { app: row.app })}</span>
                    </th>
                    <td>
                      <span class={["badge", decisionTone(row.decision)]}
                        >{label("finding.decision", row.decision)}</span
                      >
                      {#if row.declaration}
                        <br /><span class="small"
                          >{t("findings.covered_by")} <code>{row.declaration}</code>
                          {#if row.pattern}(<code>{row.pattern}</code>){/if}</span
                        >
                      {/if}
                    </td>
                    <td class="small">
                      <code class="break">{row.where.path}</code><br />
                      {label("finding.source", row.where.source)}
                      {#if row.where.directive}· <code>{row.where.directive}</code>{/if}
                    </td>
                    <td class="small">{seen(row)}</td>
                    <td class="small">
                      <div class="stack tight">
                        {#if row.decision === "blocked"}
                          <span>{t("findings.blocked_note")}</span>
                        {:else if site === "served"}
                          <span data-testid="served-note">{t("findings.served_note")}</span>
                        {:else if site === "none"}
                          <a href={router.href(`/policy/${encodeURIComponent(row.app)}/edit`)}
                            >{t("findings.write_policy")}</a
                          >
                        {:else}
                          <button
                            type="button"
                            class="button small"
                            aria-label={t("findings.add.named", { name: findingName(row) })}
                            onclick={() => {
                              added = null;
                              adding = row;
                            }}>{t("findings.add.open")}</button
                          >
                        {/if}
                        <button
                          type="button"
                          class="button small quiet"
                          aria-label={t("findings.dismiss_named", { name: findingName(row) })}
                          onclick={() => void dismiss("finding", row.key)}
                          >{t("findings.dismiss")}</button
                        >
                      </div>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {/snippet}
    </Loaded>
    {#if adding}
      {#key adding.key}
        <AddToDeclaration
          finding={adding}
          versions={sites.value?.get(adding.app) ?? []}
          onadded={(number) => {
            added = { app: adding?.app ?? "", number };
            adding = null;
            void sites.reload();
          }}
          oncancel={() => (adding = null)}
        />
      {/key}
    {/if}
  </Tabs.Content>

  <Tabs.Content value="drift" class="tab-panel stack">
    <p class="small muted prose">{t("findings.drift_text")}</p>
    <Loaded from={drift}>
      {#snippet children(rows)}
        {#if rows.length === 0}
          <p class="card muted">{t("findings.drift_none")}</p>
        {:else}
          <div class="card flush scroll-x">
            <table data-testid="drift">
              <thead>
                <tr>
                  <th scope="col">{t("findings.what")}</th>
                  <th scope="col">{t("findings.route")}</th>
                  <th scope="col">{t("findings.declarations")}</th>
                  <th scope="col">{t("findings.seen_head")}</th>
                  <th scope="col">{t("findings.todo")}</th>
                </tr>
              </thead>
              <tbody>
                {#each rows as row (row.key)}
                  {@const site = kindOf(row.app)}
                  <tr data-kind={row.kind}>
                    <th scope="row">
                      {label("drift.kind", row.kind)}
                      <br /><span class="small muted">{t("findings.site", { app: row.app })}</span>
                    </th>
                    <td class="small"><code class="break">{row.method} {row.path}</code></td>
                    <td class="small mono">
                      {row.declarations.join(", ") || "–"}
                      {#if row.policyVersion !== null}
                        <br /><span class="muted"
                          >{t("policy.version_n", { number: row.policyVersion })}</span
                        >
                      {/if}
                    </td>
                    <td class="small">{seen(row)}</td>
                    <td class="small">
                      <div class="stack tight">
                        {#if site === "served"}
                          <span>{t("findings.drift_served_note")}</span>
                        {:else}
                          <a href={router.href(`/policy/${encodeURIComponent(row.app)}/edit`)}
                            >{t("findings.drift_edit")}</a
                          >
                        {/if}
                        <button
                          type="button"
                          class="button small quiet"
                          aria-label={t("findings.dismiss_named", {
                            name: `${row.method} ${row.path}`,
                          })}
                          onclick={() => void dismiss("drift", row.key)}
                          >{t("findings.dismiss")}</button
                        >
                      </div>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {/snippet}
    </Loaded>
  </Tabs.Content>

  <Tabs.Content value="csp" class="tab-panel stack">
    <p class="small muted prose">{t("findings.csp_text")}</p>
    <Loaded from={violations}>
      {#snippet children(rows)}
        {#if rows.length === 0}
          <p class="card muted">{t("findings.csp_none")}</p>
        {:else}
          <div class="card flush scroll-x">
            <table data-testid="csp-violations">
              <thead>
                <tr>
                  <th scope="col">{t("findings.csp_blocked")}</th>
                  <th scope="col">{t("findings.csp_directive")}</th>
                  <th scope="col">{t("findings.csp_page")}</th>
                  <th scope="col">{t("findings.csp_mode")}</th>
                  <th scope="col">{t("findings.seen_head")}</th>
                </tr>
              </thead>
              <tbody>
                {#each rows as row (row.key)}
                  <tr>
                    <th scope="row">
                      <code class="break">{row.host ?? row.keyword ?? "–"}{row.path ?? ""}</code>
                      <br /><span class="small muted">{t("findings.site", { app: row.app })}</span>
                    </th>
                    <td class="small"><code>{row.directive}</code></td>
                    <td class="small"><code class="break">{row.page}</code></td>
                    <td>
                      <span class={["badge", row.enforced ? "danger" : "warn"]}
                        >{label("csp", row.enforced ? "enforce" : "report-only")}</span
                      >
                    </td>
                    <td class="small">{seen(row)}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {/snippet}
    </Loaded>
  </Tabs.Content>
</Tabs.Root>
