<script lang="ts">
  /**
   * Search in the event log, page by page, the way to the proof of each consent, and the
   * download of one party's records.
   */
  import { EVENT_TYPES } from "@consentedge/schema";
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { dateTime, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { localInputToTimestamp } from "../../shared/i18n/format.ts";
  import { saveBlob } from "../../shared/lib/download.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { api, router } from "../app.svelte.ts";
  import { eventDetail } from "../../shared/lib/event-view.ts";

  const PAGE = 25;

  let filter = $state({ app: "", subject: "", declaration: "", type: "", from: "", to: "" });
  /** The cursors of the pages opened so far; the last one is the page shown. */
  let cursors = $state<(number | null)[]>([null]);

  const page = resource(() =>
    api.events({
      app: filter.app.trim(),
      subject: filter.subject.trim(),
      declaration: filter.declaration.trim(),
      type: filter.type,
      from: localInputToTimestamp(filter.from),
      to: localInputToTimestamp(filter.to),
      limit: PAGE,
      cursor: cursors.at(-1) ?? null,
    }),
  );

  function search(): void {
    cursors = [null];
    void page.reload();
  }
  function next(cursor: number): void {
    cursors.push(cursor);
    void page.reload();
  }
  function previous(): void {
    cursors.pop();
    void page.reload();
  }

  let exportSubject = $state("");
  let exportApp = $state("");
  let exporting = $state(false);
  let exportError = $state<unknown>(undefined);
  let exported = $state(false);

  async function download(): Promise<void> {
    exporting = true;
    exportError = undefined;
    exported = false;
    try {
      const file = await api.exportSubject(exportSubject.trim(), exportApp.trim());
      saveBlob(file.blob, file.filename ?? "consentedge-records.json");
      exported = true;
    } catch (caught) {
      exportError = caught;
    } finally {
      exporting = false;
    }
  }
</script>

<PageHead title={t("records.title")} lead={t("records.lead")} />

<form
  class="card stack"
  aria-labelledby="records-filter"
  onsubmit={(event) => {
    event.preventDefault();
    search();
  }}
>
  <h2 id="records-filter">{t("records.filter")}</h2>
  <div class="form-grid">
    <div class="field">
      <label for="f-subject">{t("records.subject")}</label>
      <input
        id="f-subject"
        type="text"
        autocomplete="off"
        placeholder="person:app/id"
        bind:value={filter.subject}
      />
    </div>
    <div class="field">
      <label for="f-app">{t("policy.app")}</label>
      <input id="f-app" type="text" autocomplete="off" bind:value={filter.app} />
    </div>
    <div class="field">
      <label for="f-declaration">{t("records.declaration")}</label>
      <input
        id="f-declaration"
        type="text"
        autocomplete="off"
        spellcheck="false"
        bind:value={filter.declaration}
      />
    </div>
    <div class="field">
      <label for="f-type">{t("records.type")}</label>
      <select id="f-type" bind:value={filter.type}>
        <option value="">{t("form.any")}</option>
        {#each EVENT_TYPES as type (type)}
          <option value={type}>{label("event", type)}</option>
        {/each}
      </select>
    </div>
    <div class="field">
      <label for="f-from">{t("records.from")}</label>
      <input id="f-from" type="datetime-local" bind:value={filter.from} />
    </div>
    <div class="field">
      <label for="f-to">{t("records.to")}</label>
      <input id="f-to" type="datetime-local" bind:value={filter.to} />
    </div>
  </div>
  <div><button type="submit" class="button primary">{t("records.search")}</button></div>
</form>

<Loaded from={page}>
  {#snippet children(result)}
    {#if result.entries.length === 0}
      <p class="card muted">{t("records.none")}</p>
    {:else}
      <div class="card flush scroll-x">
        <table data-testid="records">
          <caption class="visually-hidden">{t("records.caption")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("records.seq")}</th>
              <th scope="col">{t("records.occurred")}</th>
              <th scope="col">{t("records.type")}</th>
              <th scope="col">{t("records.subject")}</th>
              <th scope="col">{t("records.about")}</th>
              <th scope="col">{t("records.origin")}</th>
            </tr>
          </thead>
          <tbody>
            {#each result.entries as entry (entry.seq)}
              <tr>
                <td>{entry.seq}</td>
                <td class="nowrap">{dateTime(entry.event.occurredAt)}</td>
                <td>{label("event", entry.event.type)}</td>
                <td class="mono small">{entry.event.subject}</td>
                <td class="mono small">
                  {eventDetail(entry.event)}
                  {#if entry.event.type === "consent"}
                    <br />
                    <a
                      href={router.href(
                        `/records/${encodeURIComponent(entry.app)}/${encodeURIComponent(entry.event.id)}`,
                      )}
                      aria-label={t("records.proof_named", { seq: entry.seq })}
                      >{t("records.proof")}</a
                    >
                  {/if}
                </td>
                <td>{label("origin", entry.event.origin)} · <code>{entry.app}</code></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
    <nav class="row between" aria-label={t("records.pages")}>
      <button type="button" class="button" disabled={cursors.length <= 1} onclick={previous}
        >{t("records.previous")}</button
      >
      <span class="small muted">{t("records.page", { page: cursors.length })}</span>
      <button
        type="button"
        class="button"
        disabled={result.next === null}
        onclick={() => result.next !== null && next(result.next)}>{t("records.next")}</button
      >
    </nav>
  {/snippet}
</Loaded>

<form
  class="card stack"
  aria-labelledby="records-export"
  onsubmit={(event) => {
    event.preventDefault();
    void download();
  }}
>
  <h2 id="records-export">{t("records.export.title")}</h2>
  <p class="prose muted">{t("records.export.text")}</p>
  <div class="form-grid">
    <div class="field">
      <label for="x-subject">{t("records.subject")}</label>
      <input
        id="x-subject"
        type="text"
        autocomplete="off"
        required
        placeholder="person:app/id"
        bind:value={exportSubject}
      />
    </div>
    <div class="field">
      <label for="x-app">{t("policy.app")}</label>
      <input
        id="x-app"
        type="text"
        autocomplete="off"
        aria-describedby="x-app-hint"
        bind:value={exportApp}
      />
      <span class="hint" id="x-app-hint">{t("records.export.app_hint")}</span>
    </div>
  </div>
  {#if exportError !== undefined}<Problem error={exportError} />{/if}
  {#if exported}<p class="notice ok" role="status">{t("records.export.done")}</p>{/if}
  <div>
    <button type="submit" class="button" disabled={exporting}>{t("records.export.action")}</button>
  </div>
</form>
