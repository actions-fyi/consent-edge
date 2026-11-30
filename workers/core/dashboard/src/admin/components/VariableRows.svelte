<script lang="ts">
  /** Template variables as rows of name and value, with rows added and removed. */
  import { t } from "../../shared/i18n/locale.svelte.ts";
  import type { VariableRow } from "../setup-form.ts";

  interface Props {
    rows: VariableRow[];
    /** Makes the IDs of the fields unique in the page. */
    prefix: string;
  }
  let { rows = $bindable(), prefix }: Props = $props();
</script>

<div class="stack tight">
  {#each rows as row, index (index)}
    <div class="row top" data-testid="variable-row">
      <div class="field grow">
        <label for={`${prefix}-name-${index}`}>{t("variables.name")}</label>
        <input
          id={`${prefix}-name-${index}`}
          class="mono"
          type="text"
          autocomplete="off"
          spellcheck="false"
          bind:value={row.name}
        />
      </div>
      <div class="field grow wide">
        <label for={`${prefix}-value-${index}`}
          >{row.name.trim() === ""
            ? t("variables.value")
            : t("variables.value_of", { name: row.name.trim() })}</label
        >
        <input
          id={`${prefix}-value-${index}`}
          type="text"
          autocomplete="off"
          bind:value={row.value}
        />
      </div>
      <button
        type="button"
        class="button small quiet field-action"
        aria-label={t("variables.remove", { name: row.name || String(index + 1) })}
        onclick={() => rows.splice(index, 1)}>{t("action.remove")}</button
      >
    </div>
  {/each}
  <p>
    <button type="button" class="button small" onclick={() => rows.push({ name: "", value: "" })}
      >{t("variables.add")}</button
    >
  </p>
</div>
