<script lang="ts">
  /**
   * What needs attention: setup, policy versions that wait for the privacy contact, findings
   * nothing declares, requests near their deadline, deletion tasks that are open, records that
   * wait for delivery, the log.
   */
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { dateTime, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { isMessageKey } from "../../shared/i18n/translate.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { api, router, setup } from "../app.svelte.ts";
  import { waitingRows, waitingTotal } from "../waiting.ts";

  const pending = resource(() => api.pendingVersions());
  const unknown = resource(() => api.findings({ decision: "unknown" }));
  const requests = resource(() => api.requests({ open: true }));
  const tasks = resource(() => api.deletionTasks({ status: "open" }));
  const waiting = resource(() => api.waiting());
  const log = resource(() => api.verifyLog());

  const checkText = (id: string, fallback: string): string => {
    const key = `setup.check.${id}`;
    return isMessageKey(key) ? t(key) : fallback;
  };
</script>

<PageHead title={t("overview.title")} lead={t("overview.lead")} />

<div class="form-grid">
  <section class="card stack" aria-labelledby="ov-policy">
    <h2 id="ov-policy">{t("overview.pending.title")}</h2>
    <Loaded from={pending}>
      {#snippet children(versions)}
        <p>
          <span class={["badge", versions.length > 0 ? "warn" : "ok"]} data-testid="pending-count"
            >{versions.length}</span
          >
          {versions.length > 0 ? t("overview.pending.some") : t("overview.pending.none")}
        </p>
      {/snippet}
    </Loaded>
    <p><a href={router.href("/policy")}>{t("overview.pending.link")}</a></p>
  </section>

  <section class="card stack" aria-labelledby="ov-findings">
    <h2 id="ov-findings">{t("overview.findings.title")}</h2>
    <Loaded from={unknown}>
      {#snippet children(list)}
        <p>
          <span class={["badge", list.length > 0 ? "danger" : "ok"]} data-testid="unknown-count"
            >{list.length}</span
          >
          {t("overview.findings.unknown")}
        </p>
      {/snippet}
    </Loaded>
    <p><a href={router.href("/findings")}>{t("overview.findings.link")}</a></p>
  </section>

  <section class="card stack" aria-labelledby="ov-requests">
    <h2 id="ov-requests">{t("overview.requests.title")}</h2>
    <Loaded from={requests}>
      {#snippet children(list)}
        <p>
          <span class={["badge", list.overdue > 0 ? "danger" : "ok"]}>{list.overdue}</span>
          {t("overview.requests.overdue")}
        </p>
        <p><span class="badge">{list.requests.length}</span> {t("overview.requests.open")}</p>
      {/snippet}
    </Loaded>
    <p><a href={router.href("/requests")}>{t("overview.requests.link")}</a></p>
  </section>

  <section class="card stack" aria-labelledby="ov-tasks">
    <h2 id="ov-tasks">{t("overview.tasks.title")}</h2>
    <Loaded from={tasks}>
      {#snippet children(list)}
        <p>
          <span class={["badge", list.counts.open > 0 ? "warn" : "ok"]} data-testid="tasks-open"
            >{list.counts.open}</span
          >
          {t("overview.tasks.open")}
        </p>
        {#if list.counts.oldestOpen !== null}
          <p class="small muted">
            {t("overview.tasks.oldest", { when: dateTime(list.counts.oldestOpen) })}
          </p>
        {/if}
      {/snippet}
    </Loaded>
    <p><a href={router.href("/tasks")}>{t("overview.tasks.link")}</a></p>
  </section>

  <section class="card stack" aria-labelledby="ov-waiting" data-testid="waiting">
    <h2 id="ov-waiting">{t("overview.waiting.title")}</h2>
    <Loaded from={waiting}>
      {#snippet children(status)}
        {@const total = waitingTotal(status)}
        <p>
          <span class={["badge", total.waiting > 0 ? "warn" : "ok"]} data-testid="waiting-count"
            >{total.waiting}</span
          >
          {total.waiting > 0 ? t("overview.waiting.some") : t("overview.waiting.none")}
        </p>
        {#if total.since !== null}
          <p class="small muted" data-testid="waiting-since">
            {t("overview.waiting.since", { when: dateTime(total.since) })}
          </p>
        {/if}
        <table class="small">
          <thead>
            <tr>
              <th scope="col">{t("overview.waiting.where")}</th>
              <th scope="col">{t("overview.waiting.count")}</th>
              <th scope="col">{t("overview.waiting.oldest")}</th>
            </tr>
          </thead>
          <tbody>
            {#each waitingRows(status) as row (row.key)}
              <tr data-source={row.source} data-app={row.app ?? ""}>
                <th scope="row">
                  {label("waiting.source", row.source)}{#if row.app !== null}{" "}<code
                      >{row.app}</code
                    >{/if}
                </th>
                <td>{row.waiting}</td>
                <td class="nowrap">
                  {row.since === null ? "–" : dateTime(row.since)}
                  {#if row.reportedAt !== null}
                    <br /><span class="muted"
                      >{t("overview.waiting.reported", { when: dateTime(row.reportedAt) })}</span
                    >
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/snippet}
    </Loaded>
    <p class="small muted prose">{t("overview.waiting.text")}</p>
  </section>

  <section class="card stack" aria-labelledby="ov-log">
    <h2 id="ov-log">{t("overview.log.title")}</h2>
    <Loaded from={log}>
      {#snippet children(status)}
        <p>
          {#if status.verification.ok && status.archive.ok && status.checkpoint.ok}
            <span class="badge ok">{t("log.ok")}</span>
          {:else}
            <span class="badge danger">{t("log.fault")}</span>
          {/if}
          {t("log.entries", { count: status.head.seq })}
        </p>
      {/snippet}
    </Loaded>
    <p><a href={router.href("/log")}>{t("overview.log.link")}</a></p>
  </section>
</div>

<section class="card stack" aria-labelledby="ov-setup">
  <h2 id="ov-setup">{t("overview.setup.title")}</h2>
  <Loaded from={setup}>
    {#snippet children(status)}
      <ul class="plain-list stack tight">
        {#each status.checks as check (check.id)}
          <li class="row top">
            <span class={["badge", check.ok ? "ok" : check.required ? "danger" : "warn"]}
              >{check.ok
                ? t("setup.check.done")
                : check.required
                  ? t("setup.check.required")
                  : t("setup.check.recommended")}</span
            >
            <span class="grow">{checkText(check.id, check.detail)}</span>
          </li>
        {/each}
      </ul>
    {/snippet}
  </Loaded>
  <p><a href={router.href("/setup")}>{t("overview.setup.link")}</a></p>
</section>
