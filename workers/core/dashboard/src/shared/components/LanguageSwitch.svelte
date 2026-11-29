<script lang="ts">
  /** Switches between the languages the dashboards are written in. */
  import { locale, setLocale, t } from "../i18n/locale.svelte.ts";
  import { LOCALE_NAMES, LOCALES } from "../i18n/translate.ts";
</script>

<div class="lang row" role="group" aria-label={t("language.label")}>
  {#each LOCALES as code (code)}
    <button
      type="button"
      lang={code}
      aria-pressed={locale() === code}
      onclick={() => setLocale(code)}>{LOCALE_NAMES[code]}</button
    >
  {/each}
</div>
