<script lang="ts">
  /**
   * Verification of the hash-chained event log: every entry names the hash of the one before it,
   * so a changed, removed or reordered record shows. Long logs are verified stretch by stretch.
   */
  import PageHead from "../../shared/components/PageHead.svelte";
  import Problem from "../../shared/components/Problem.svelte";
  import { dateTime, label, t } from "../../shared/i18n/locale.svelte.ts";
  import type { LogStatus } from "../api.ts";
  import { api } from "../app.svelte.ts";

  let status = $state<LogStatus | null>(null);
  let checked = $state(0);
  let running = $state(false);
  let error = $state<unknown>(undefined);
  let finishedAt = $state<number | null>(null);

  /** Verifies the whole log, one stretch after the other, until its end or the first fault. */
  async function verify(deep: boolean): Promise<void> {
    running = true;
    error = undefined;
    checked = 0;
    finishedAt = null;
    try {
      let after = 0;
      for (;;) {
        const part = await api.verifyLog({ after, deep: deep && after === 0 });
        status =
          after === 0
            ? part
            : {
                ...part,
                archive: status?.archive ?? part.archive,
                checkpoint: status?.checkpoint ?? part.checkpoint,
              };
        checked += part.verification.checked;
        if (!part.verification.ok || part.verification.complete) break;
        if (part.verification.head.seq <= after) break;
        after = part.verification.head.seq;
      }
      finishedAt = Date.now();
    } catch (caught) {
      error = caught;
    } finally {
      running = false;
    }
  }

  void verify(false);
</script>

<PageHead title={t("log.title")} lead={t("log.lead")}>
  {#snippet actions()}
    <button type="button" class="button" disabled={running} onclick={() => void verify(false)}
      >{t("log.verify")}</button
    >
    <button type="button" class="button" disabled={running} onclick={() => void verify(true)}
      >{t("log.verify_deep")}</button
    >
  {/snippet}
</PageHead>

{#if error !== undefined}<Problem {error} retry={() => void verify(false)} />{/if}
{#if running}<p class="muted" role="status">{t("log.running", { count: checked })}</p>{/if}

{#if status}
  <section class="card stack" aria-labelledby="log-chain">
    <h2 id="log-chain">{t("log.chain")}</h2>
    {#if status.verification.ok}
      <p class="notice ok" role="status" data-testid="log-status">
        {t("log.chain_ok", { count: checked })}
      </p>
    {:else}
      <p class="notice danger" role="alert" data-testid="log-status">
        {t("log.chain_fault", {
          seq: status.verification.seq,
          fault: label("log.fault", status.verification.fault),
        })}
      </p>
    {/if}
    <dl class="facts">
      <dt>{t("log.head")}</dt>
      <dd>{t("log.entries", { count: status.head.seq })}</dd>
      <dt>{t("log.head_hash")}</dt>
      <dd><code>{status.head.hash}</code></dd>
      {#if finishedAt !== null}
        <dt>{t("log.verified_at")}</dt>
        <dd>{dateTime(finishedAt)}</dd>
      {/if}
    </dl>
    {#if status.checkpoint.status === "none"}
      <p class="small muted prose">{t("log.checkpoint_none")}</p>
    {:else if status.checkpoint.ok}
      <p class="notice ok" data-testid="log-checkpoint">
        {t("log.checkpoint_ok", {
          seq: status.checkpoint.checkpoint?.seq ?? 0,
          at: dateTime(status.checkpoint.checkpoint?.at ?? 0),
        })}
      </p>
    {:else}
      <p class="notice danger" role="alert" data-testid="log-checkpoint">
        {t("log.checkpoint_fault", {
          seq: status.checkpoint.checkpoint?.seq ?? 0,
          fault: label("log.checkpoint.fault", status.checkpoint.status),
        })}
      </p>
    {/if}
    <p class="small muted prose">{t("log.head_note")}</p>
  </section>

  <section class="card stack" aria-labelledby="log-archive">
    <h2 id="log-archive">{t("log.archive")}</h2>
    {#if status.archive.segments === 0}
      <p class="muted">{t("log.archive_empty")}</p>
    {:else if status.archive.ok}
      <p class="notice ok">
        {status.archive.deep ? t("log.archive_ok_deep") : t("log.archive_ok")}
      </p>
    {:else}
      <p class="notice danger" role="alert">
        {t("log.archive_fault", {
          seq: status.archive.fault?.fromSeq ?? 0,
          fault: label("log.archive.fault", status.archive.fault?.fault ?? ""),
        })}
      </p>
    {/if}
    <dl class="facts">
      <dt>{t("log.archive_segments")}</dt>
      <dd>{status.archive.segments}</dd>
      <dt>{t("log.archive_up_to")}</dt>
      <dd>{status.archive.archivedUpTo}</dd>
    </dl>
  </section>
{/if}
