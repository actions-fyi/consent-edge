<script lang="ts">
  /**
   * Data-subject requests with their one-month deadlines. Overdue requests are marked in words
   * and colour and come first.
   */
  import { REQUEST_STATUSES } from "@consentedge/schema";
  import Confirm from "../../shared/components/Confirm.svelte";
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { date, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { daysOverdue, daysUntil, deadlineTone } from "../../shared/lib/deadline.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import type { RequestView } from "../api.ts";
  import { api, router } from "../app.svelte.ts";
  import { requestTone } from "../tones.ts";

  let show = $state<"open" | "overdue" | "all">("open");
  let status = $state("");
  const now = Date.now();

  const list = resource(() =>
    api.requests({ open: show === "open", overdue: show === "overdue", status }),
  );

  let error = $state<unknown>(undefined);
  let completing = $state<RequestView | null>(null);
  let confirmOpen = $state(false);

  async function retry(request: RequestView): Promise<void> {
    error = undefined;
    try {
      await api.retryRequest(request.id);
      await list.reload();
    } catch (caught) {
      error = caught;
    }
  }

  async function complete(): Promise<void> {
    if (completing === null) return;
    await api.completeRequest(completing.id);
    await list.reload();
  }

  function deadlineText(request: RequestView): string {
    if (request.status === "completed") return t("requests.done");
    if (request.overdue) {
      return t("requests.overdue_by", { days: Math.max(1, daysOverdue(request.deadline, now)) });
    }
    return t("requests.days_left", { days: Math.max(0, daysUntil(request.deadline, now)) });
  }
</script>

<PageHead title={t("requests.title")} lead={t("requests.lead")} />

<form
  class="card row"
  aria-label={t("records.filter")}
  onsubmit={(event) => event.preventDefault()}
>
  <div class="field">
    <label for="r-show">{t("requests.show")}</label>
    <select id="r-show" bind:value={show} onchange={() => void list.reload()}>
      <option value="open">{t("requests.show.open")}</option>
      <option value="overdue">{t("requests.show.overdue")}</option>
      <option value="all">{t("requests.show.all")}</option>
    </select>
  </div>
  <div class="field">
    <label for="r-status">{t("requests.status")}</label>
    <select id="r-status" bind:value={status} onchange={() => void list.reload()}>
      <option value="">{t("form.any")}</option>
      {#each REQUEST_STATUSES as name (name)}
        <option value={name}>{label("request.status", name)}</option>
      {/each}
    </select>
  </div>
</form>

{#if error !== undefined}<Problem {error} />{/if}

<Loaded from={list}>
  {#snippet children(result)}
    {#if result.overdue > 0}
      <p class="notice danger" role="status" data-testid="overdue-banner">
        {t("requests.overdue_banner", { count: result.overdue })}
      </p>
    {/if}
    {#if result.requests.length === 0}
      <p class="card muted">{t("requests.none")}</p>
    {:else}
      <div class="card flush scroll-x">
        <table>
          <thead>
            <tr>
              <th scope="col">{t("requests.kind")}</th>
              <th scope="col">{t("records.subject")}</th>
              <th scope="col">{t("requests.status")}</th>
              <th scope="col">{t("requests.filed")}</th>
              <th scope="col">{t("requests.deadline")}</th>
              <th scope="col"><span class="visually-hidden">{t("table.actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {#each result.requests as request (request.id)}
              {@const tone = deadlineTone(request, now)}
              <tr data-overdue={request.overdue} data-request={request.id}>
                <th scope="row">
                  {label("request.kind", request.kind)}
                  {#if request.declaration}<br /><code class="small">{request.declaration}</code>{/if}
                </th>
                <td class="mono small">{request.subject}</td>
                <td>
                  <span class={["badge", requestTone(request.status, request.overdue)]}
                    >{label("request.status", request.status)}</span
                  >
                  {#if request.tasks.total > 0}
                    <br /><a
                      class="small"
                      data-testid="request-tasks"
                      href={router.href("/tasks")}
                      >{t("requests.tasks", {
                        open: request.tasks.open,
                        total: request.tasks.total,
                      })}</a
                    >
                  {/if}
                </td>
                <td class="nowrap">{date(request.createdAt)}</td>
                <td class="nowrap">
                  {date(request.deadline)}<br />
                  <span
                    class={[
                      "badge",
                      tone === "overdue"
                        ? "danger"
                        : tone === "soon"
                          ? "warn"
                          : tone === "done"
                            ? "ok"
                            : "",
                    ]}>{deadlineText(request)}</span
                  >
                </td>
                <td>
                  <div class="row">
                    {#if request.status === "pending" || request.status === "failed"}
                      <button
                        type="button"
                        class="button small"
                        onclick={() => void retry(request)}>{t("requests.retry")}</button
                      >
                    {/if}
                    {#if request.status !== "completed"}
                      <button
                        type="button"
                        class="button small"
                        onclick={() => {
                          completing = request;
                          confirmOpen = true;
                        }}>{t("requests.complete")}</button
                      >
                    {/if}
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

<Confirm
  bind:open={confirmOpen}
  title={t("requests.complete_title")}
  confirm={t("requests.complete")}
  onconfirm={complete}
>
  {t("requests.complete_text")}
</Confirm>
