<script lang="ts">
  /** Shows why an API call failed, in the user's language where the reason is known. */
  import { ApiError } from "../api/client.ts";
  import { t } from "../i18n/locale.svelte.ts";
  import { isMessageKey } from "../i18n/translate.ts";

  interface Props {
    error: unknown;
    /** Offers to try again. */
    retry?: (() => void) | undefined;
  }
  let { error, retry }: Props = $props();

  const message = $derived.by(() => {
    if (!(error instanceof ApiError)) return t("error.unexpected");
    if (error.status === 0) return t("error.network");
    const byCode = `error.code.${error.code ?? ""}`;
    if (isMessageKey(byCode)) return t(byCode);
    const byStatus = `error.status.${error.status}`;
    if (isMessageKey(byStatus)) return t(byStatus);
    return t("error.status", { status: error.status });
  });
  const issues = $derived.by(() => {
    if (!(error instanceof ApiError)) return [];
    const list = error.problem?.["issues"];
    if (!Array.isArray(list)) return [];
    // Core names where an input is wrong (`{ path, message }`), never what was sent.
    return list.flatMap((issue: unknown): string[] => {
      if (typeof issue === "string") return [issue];
      if (typeof issue !== "object" || issue === null) return [];
      const { path, message: what } = issue as { path?: unknown; message?: unknown };
      if (typeof what !== "string") return [];
      return [typeof path === "string" && path !== "" ? `${path}: ${what}` : what];
    });
  });
</script>

<div class="notice danger" role="alert">
  <div class="grow stack tight">
    <p>{message}</p>
    {#if issues.length > 0}
      <ul class="small">
        {#each issues as issue (issue)}
          <li>{issue}</li>
        {/each}
      </ul>
    {/if}
  </div>
  {#if retry}
    <button type="button" class="button small" onclick={retry}>{t("action.retry")}</button>
  {/if}
</div>
