<script lang="ts">
  /**
   * Deletion tasks (protocol §7, "Holdings and deletion"): the manual deletion steps a
   * withdrawal or an erasure leaves where the app cannot delete itself. The privacy contact
   * deletes the data at the target by the reference, then marks the task done here. Core tells
   * the app, and an erasure request completes when its last task is done.
   */
  import { DELETION_TASK_STATUSES } from "@consentedge/schema";
  import Confirm from "../../shared/components/Confirm.svelte";
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { dateTime, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import type { AdminDeletionTask } from "../api.ts";
  import { api } from "../app.svelte.ts";

  let filter = $state({ status: "open", app: "", subject: "" });
  /** The cursors of the pages opened so far; the last one is the page shown. */
  let cursors = $state<(string | null)[]>([null]);

  const page = resource(() =>
    api.deletionTasks({
      status: filter.status,
      app: filter.app.trim(),
      subject: filter.subject.trim(),
      cursor: cursors.at(-1) ?? null,
    }),
  );

  let finishing = $state<AdminDeletionTask | null>(null);
  let confirmOpen = $state(false);

  function search(): void {
    cursors = [null];
    void page.reload();
  }

  async function finish(): Promise<void> {
    if (finishing === null) return;
    await api.completeTask(finishing.task.app, finishing.id);
    await page.reload();
  }
</script>

<PageHead title={t("tasks.title")} lead={t("tasks.lead")} />

<form
  class="card row"
  aria-label={t("records.filter")}
  onsubmit={(event) => {
    event.preventDefault();
    search();
  }}
>
  <div class="field">
    <label for="t-status">{t("requests.status")}</label>
    <select id="t-status" bind:value={filter.status} onchange={search}>
      <option value="">{t("form.any")}</option>
      {#each DELETION_TASK_STATUSES as status (status)}
        <option value={status}>{label("task.status", status)}</option>
      {/each}
    </select>
  </div>
  <div class="field">
    <label for="t-app">{t("policy.app")}</label>
    <input id="t-app" type="text" autocomplete="off" spellcheck="false" bind:value={filter.app} />
  </div>
  <div class="field grow">
    <label for="t-subject">{t("records.subject")}</label>
    <input
      id="t-subject"
      class="mono"
      type="text"
      autocomplete="off"
      spellcheck="false"
      bind:value={filter.subject}
    />
  </div>
  <button type="submit" class="button field-action">{t("records.search")}</button>
</form>

<Loaded from={page}>
  {#snippet children(result)}
    <p class="small muted" data-testid="task-counts">
      {t("tasks.counts", { open: result.counts.open, total: result.counts.total })}
      {#if result.counts.oldestOpen !== null}
        · {t("overview.tasks.oldest", { when: dateTime(result.counts.oldestOpen) })}
      {/if}
    </p>
    {#if result.tasks.length === 0}
      <p class="card muted">{t("tasks.none")}</p>
    {:else}
      <div class="card flush scroll-x">
        <table data-testid="tasks">
          <thead>
            <tr>
              <th scope="col">{t("tasks.target")}</th>
              <th scope="col">{t("tasks.reference")}</th>
              <th scope="col">{t("tasks.instructions")}</th>
              <th scope="col">{t("tasks.why")}</th>
              <th scope="col">{t("requests.status")}</th>
              <th scope="col"><span class="visually-hidden">{t("table.actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {#each result.tasks as entry (entry.id)}
              {@const task = entry.task}
              <tr data-task={entry.id} data-status={entry.status}>
                <th scope="row">
                  {label("deletion.kind", task.target.kind)}
                  <code>{task.target.name}</code><br />
                  <span class="small muted">{task.app} · <code>{task.declaration}</code></span>
                </th>
                <td>
                  <code data-testid="task-ref">{task.ref}</code><br />
                  <span class="mono small muted">{task.subject}</span>
                </td>
                <td class="prose" data-testid="task-instructions">
                  {#if task.instructions === ""}
                    <span class="muted">{t("tasks.no_instructions")}</span>
                  {:else}
                    {task.instructions}
                  {/if}
                </td>
                <td class="nowrap">
                  {label("task.cause", task.cause)}
                  {#if task.request !== undefined}
                    <br /><code class="small" title={task.request}>{task.request.slice(0, 8)}</code>
                  {/if}
                  <br /><span class="small muted">{dateTime(task.createdAt)}</span>
                </td>
                <td>
                  <span class={["badge", entry.status === "done" ? "ok" : "warn"]}
                    >{label("task.status", entry.status)}</span
                  >
                  {#if entry.doneAt !== null}
                    <br /><span class="small muted"
                      >{dateTime(entry.doneAt)}{#if entry.doneBy !== null}
                        · {entry.doneBy}{/if}</span
                    >
                  {/if}
                </td>
                <td>
                  {#if entry.status === "open"}
                    <button
                      type="button"
                      class="button small"
                      disabled={!entry.mayDecide}
                      title={entry.mayDecide ? undefined : t("tasks.not_contact")}
                      onclick={() => {
                        finishing = entry;
                        confirmOpen = true;
                      }}>{t("tasks.done")}</button
                    >
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      {#if result.tasks.some((entry) => entry.status === "open" && !entry.mayDecide)}
        <p class="notice" role="note" data-testid="tasks-not-contact">{t("tasks.not_contact")}</p>
      {/if}
    {/if}
    <div class="row">
      {#if cursors.length > 1}
        <button
          type="button"
          class="button small"
          onclick={() => {
            cursors = cursors.slice(0, -1);
            void page.reload();
          }}>{t("records.previous")}</button
        >
      {/if}
      {#if result.next !== null}
        <button
          type="button"
          class="button small"
          onclick={() => {
            cursors = [...cursors, result.next];
            void page.reload();
          }}>{t("records.next")}</button
        >
      {/if}
    </div>
  {/snippet}
</Loaded>

<Confirm
  bind:open={confirmOpen}
  title={t("tasks.done_title")}
  confirm={t("tasks.done")}
  onconfirm={finish}
>
  {t("tasks.done_text")}
</Confirm>
