<script lang="ts">
  /** Shown instead of the dashboard when core refuses the sign-in. */
  import type { ApiError } from "../../shared/api/client.ts";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { t } from "../../shared/i18n/locale.svelte.ts";

  let { error }: { error: ApiError } = $props();

  const reason = $derived(
    error.code === "admin_not_configured"
      ? t("signin.not_configured")
      : error.status === 404
        ? t("signin.wrong_host")
        : t("signin.required"),
  );
</script>

<div class="stack prose">
  <PageHead title={t("signin.title")} />
  <div class="notice warn" role="alert"><p>{reason}</p></div>
  <p class="muted">{t("signin.holds_nothing")}</p>
</div>
