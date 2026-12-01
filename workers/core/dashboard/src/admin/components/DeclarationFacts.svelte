<script lang="ts">
  /**
   * The declarations of a policy version as a table: whether each needs consent, the zones in
   * which it is active (protocol §3, "Zones") and how its data is deleted where the SDK cannot
   * delete it itself (protocol §3, "Deletion"). The text of a rule is shown as plain text.
   */
  import type { DeclarationSnapshot } from "@consentedge/schema";
  import { label, t } from "../../shared/i18n/locale.svelte.ts";
  import { isSafeHref } from "../../shared/lib/markdown.ts";

  let { declarations }: { declarations: readonly DeclarationSnapshot[] } = $props();
</script>

<div class="scroll-x">
  <table data-testid="declaration-facts">
    <thead>
      <tr>
        <th scope="col">{t("policy.declaration")}</th>
        <th scope="col">{t("editor.field.optional")}</th>
        <th scope="col">{t("policy.zones")}</th>
        <th scope="col">{t("policy.deletion")}</th>
      </tr>
    </thead>
    <tbody>
      {#each declarations as declaration (declaration.id)}
        <tr data-declaration={declaration.id}>
          <th scope="row"><code>{declaration.id}</code></th>
          <td>{declaration.optional ? t("editor.optional.true") : t("editor.optional.false")}</td>
          <td data-testid="zones">
            {#if declaration.zones.length === 0}
              <span class="muted">{t("policy.zones_everywhere")}</span>
            {:else}
              {#each declaration.zones as zone, index (zone)}{index > 0 ? ", " : ""}<code
                  >{zone}</code
                >{/each}
              {#if !declaration.optional}
                <br /><span class="small muted">{t("policy.zones_required")}</span>
              {/if}
            {/if}
          </td>
          <td data-testid="deletion">
            {#if declaration.deletion.length === 0}
              <span class="muted">{t("policy.deletion_none")}</span>
            {:else}
              <ul class="plain-list stack tight small">
                {#each declaration.deletion as rule (`${rule.kind} ${rule.pattern}`)}
                  <li>
                    <span class="badge">{label("deletion.how", rule.how)}</span>
                    {label("deletion.kind", rule.kind)}
                    <code>{rule.pattern}</code>: {rule.text}
                    {#if rule.how === "user" && rule.link !== undefined && isSafeHref(rule.link)}
                      <a href={rule.link} rel="noopener noreferrer">{rule.link}</a>
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>
