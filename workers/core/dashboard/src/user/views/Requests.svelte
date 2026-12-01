<script lang="ts">
  /**
   * Export and erasure requests: filing one, and the status of those filed. Core hands a request
   * to the app, which holds the data; the deadline is one month.
   */
  import Confirm from "../../shared/components/Confirm.svelte";
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { date, dateTime, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { isSafeHref } from "../../shared/lib/markdown.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { describeSubject } from "../../shared/lib/subject.ts";
  import type { RequestView, SessionInfo, UserApi } from "../api.ts";
  import Guidance from "../components/Guidance.svelte";

  let { api, session }: { api: UserApi; session: SessionInfo } = $props();

  // What core requires for filing and for reading requests: the authority, and that a person
  // acts for themselves.
  const allowed = $derived.by(() => {
    const { kind } = describeSubject(session.subject);
    return (
      session.authority.includes("data.request") &&
      kind !== "device" &&
      (kind !== "person" || session.subject === session.actor)
    );
  });

  // Reading one request asks the app for its status, which is how a download link arrives. Open
  // requests are read one by one; completed ones only on demand.
  const requests = resource(async () => {
    if (!allowed) return [];
    const list = await api.requests();
    return Promise.all(
      list.map((request) =>
        request.status === "completed" && request.kind !== "export"
          ? request
          : api.request(request.id).catch(() => request),
      ),
    );
  });

  let error = $state<unknown>(undefined);
  let filing = $state(false);
  let erasing = $state(false);
  let announced = $state("");

  async function file(kind: "export" | "erasure"): Promise<void> {
    filing = true;
    error = undefined;
    try {
      const request = await api.fileRequest(kind);
      announced = t("user.requests.filed", { deadline: date(request.deadline) });
      await requests.reload();
    } catch (caught) {
      error = caught;
      if (kind === "erasure") throw caught;
    } finally {
      filing = false;
    }
  }

  const tone = (request: RequestView): string =>
    request.status === "completed"
      ? "ok"
      : request.overdue || request.status === "failed"
        ? "danger"
        : "info";
</script>

<PageHead title={t("user.requests.title")} lead={t("user.requests.lead")} />

<section class="form-grid" aria-label={t("user.requests.new")}>
  <div class="card stack">
    <h2>{t("user.requests.export_title")}</h2>
    <p class="muted">{t("user.requests.export_text")}</p>
    <div>
      <button
        type="button"
        class="button primary"
        disabled={!allowed || filing}
        onclick={() => void file("export")}>{t("user.requests.export_action")}</button
      >
    </div>
  </div>
  <div class="card stack">
    <h2>{t("user.requests.erasure_title")}</h2>
    <p class="muted">{t("user.requests.erasure_text")}</p>
    <div>
      <button
        type="button"
        class="button danger"
        disabled={!allowed || filing}
        onclick={() => (erasing = true)}>{t("user.requests.erasure_action")}</button
      >
    </div>
  </div>
</section>
{#if !allowed}
  <p class="notice warn" role="note">{t("user.requests.not_allowed")}</p>
{/if}
{#if error !== undefined}<Problem {error} />{/if}
{#if announced !== ""}
  <p class="notice ok" role="status" data-testid="request-filed">{announced}</p>
{/if}

<section class="stack" aria-labelledby="requests-list">
  <h2 id="requests-list">{t("user.requests.yours")}</h2>
  <Loaded from={requests}>
    {#snippet children(list)}
      {#if list.length === 0}
        <p class="card muted">{t("user.requests.none")}</p>
      {:else}
        <ul class="plain-list stack" data-testid="requests">
          {#each list as request (request.id)}
            <li class="card stack tight" data-kind={request.kind} data-status={request.status}>
              <div class="row between">
                <h3>{label("request.kind", request.kind)}</h3>
                <span class={["badge", tone(request)]}
                  >{label("user.request.status", request.status)}</span
                >
              </div>
              <dl class="facts">
                <dt>{t("requests.filed")}</dt>
                <dd>{dateTime(request.createdAt)}</dd>
                {#if request.declaration}
                  <dt>{t("user.requests.only_declaration")}</dt>
                  <dd><code>{request.declaration}</code></dd>
                {/if}
                {#if request.status === "completed"}
                  <dt>{t("user.requests.completed")}</dt>
                  <dd>{dateTime(request.completedAt)}</dd>
                {:else}
                  <dt>{t("user.requests.answer_by")}</dt>
                  <dd>
                    {date(request.deadline)}
                    {#if request.overdue}
                      <span class="badge danger">{t("user.requests.overdue")}</span>
                    {/if}
                  </dd>
                {/if}
              </dl>
              {#if request.tasks.open > 0}
                <p class="small" data-testid="request-tasks">
                  {t("user.requests.tasks_open", { open: request.tasks.open })}
                </p>
              {/if}
              <Guidance guidance={request.guidance} />
              {#if request.download && isSafeHref(request.download.url)}
                <p>
                  <a href={request.download.url} rel="noopener noreferrer"
                    >{t("user.requests.download")}</a
                  >
                  <span class="small muted"
                    >{t("user.requests.download_until", {
                      when: dateTime(request.download.expiresAt),
                    })}</span
                  >
                </p>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/snippet}
  </Loaded>
</section>

<Confirm
  bind:open={erasing}
  title={t("user.requests.erasure_confirm_title")}
  confirm={t("user.requests.erasure_action")}
  danger
  onconfirm={() => file("erasure")}
>
  {t("user.requests.erasure_confirm_text")}
</Confirm>
