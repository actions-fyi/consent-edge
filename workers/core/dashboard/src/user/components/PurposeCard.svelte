<script lang="ts">
  /**
   * One purpose in the privacy centre. Everything needed to decide stands next to the switch: the
   * published text, the purpose and its legal basis, the data, how long it is kept and who
   * receives it (legal rule N3). The same switch grants and withdraws (legal rule C5).
   */
  import Confirm from "../../shared/components/Confirm.svelte";
  import Markdown from "../../shared/components/Markdown.svelte";
  import Toggle from "../../shared/components/Toggle.svelte";
  import { date, label, locale, t } from "../../shared/i18n/locale.svelte.ts";
  import { isMessageKey } from "../../shared/i18n/translate.ts";
  import { formatDuration } from "../../shared/lib/duration.ts";
  import type { ChoiceView } from "../api.ts";
  import { offersErasure, purposeText, switchView } from "../purpose-view.ts";

  interface Props {
    choice: ChoiceView;
    /** True when core asks for a decision on this purpose. */
    prompted?: boolean;
    /** Something to tell the user about their last attempt to decide, e.g. why it must wait. */
    note?: string | undefined;
    /** Records the decision. Absent for purposes that are not decided here. */
    onchange?: ((granted: boolean) => Promise<void>) | undefined;
    /**
     * Records an objection. Offered for purposes that run on a legitimate interest or on the
     * terms of a public source, when core says this session may object.
     */
    onobject?: (() => Promise<void>) | undefined;
    /** Files an erasure request for the data of this purpose alone. Offered for optional ones. */
    onerase?: (() => Promise<void>) | undefined;
  }
  let { choice, prompted = false, note, onchange, onobject, onerase }: Props = $props();

  let objecting = $state(false);
  let erasing = $state(false);
  const canObject = $derived(choice.canObject && onobject !== undefined);
  const canErase = $derived(onerase !== undefined && offersErasure(choice));

  const text = $derived(purposeText(choice));
  const view = $derived(switchView(choice));
  const id = $derived(`purpose-${choice.purpose.replaceAll(/[^a-z0-9]+/gi, "-")}`);
  const consent = $derived(choice.instrument === "consent");
  const blockedText = $derived.by(() => {
    if (view.blocked === null) return null;
    const key = `user.blocked.${view.blocked}`;
    return isMessageKey(key) ? t(key) : t("user.blocked.other");
  });
</script>

<article class="card stack" aria-labelledby={`${id}-title`} data-purpose={choice.purpose}>
  <div class="row between top">
    <div class="grow stack tight">
      <h3 id={`${id}-title`}>{text.title}</h3>
      {#if prompted}
        <p><span class="badge info">{t("user.choice.prompted")}</span></p>
      {/if}
    </div>
    {#if consent && onchange}
      <Toggle
        checked={view.on}
        disabled={!view.usable}
        label={t("user.choice.switch", { purpose: text.title })}
        describedby={`${id}-about ${id}-state`}
        onText={t("user.choice.on")}
        offText={t("user.choice.off")}
        {onchange}
      />
    {:else if choice.grant?.state === "objected"}
      <span class="badge warn" data-testid="objected">{t("user.choice.stopped")}</span>
    {:else}
      <span class="badge">{t("user.choice.always")}</span>
    {/if}
  </div>

  <div id={`${id}-about`} class="stack">
    {#if text.body.length > 0}
      <Markdown blocks={text.body} level={4} />
    {:else if choice.section === null}
      <p class="muted">{t("user.choice.no_text")}</p>
    {/if}
    <dl class="facts">
      <dt>{t("user.choice.purpose")}</dt>
      <dd>
        <code>{choice.purpose}</code>
        <span class="small muted">· {label("user.basis", choice.instrument)}</span>
      </dd>
      <dt>{t("user.choice.data")}</dt>
      <dd>
        <ul class="plain-list">
          {#each Object.entries(choice.data) as [item, operations] (item)}
            <li>
              <code>{item}</code>
              <span class="small muted"
                >· {operations.map((operation) => label("operation", operation)).join(", ")}</span
              >
            </li>
          {/each}
        </ul>
      </dd>
      <dt>{t("user.choice.retention")}</dt>
      <dd>
        {choice.retention
          ? formatDuration(locale(), choice.retention)
          : t("user.choice.no_retention")}
      </dd>
      <dt>{t("user.choice.recipients")}</dt>
      <dd>
        {#if choice.recipients.length === 0}
          {t("user.choice.no_recipients")}
        {:else}
          <ul class="tags">
            {#each choice.recipients as recipient (recipient)}
              <li class="badge">{recipient}</li>
            {/each}
          </ul>
        {/if}
      </dd>
    </dl>
  </div>

  <p id={`${id}-state`} class="small muted" data-testid="choice-state">
    {#if !consent}
      {t("user.choice.not_consent")}
      {#if choice.grant?.state === "objected"}
        {t("user.choice.objected_on", { when: date(choice.grant.occurredAt) })}
      {:else if canObject}
        {t("user.choice.object_here")}
      {:else if choice.instrument === "legitimate_interest"}
        {t("user.choice.object")}
      {/if}
    {:else if view.outdated}
      {t("user.choice.outdated")}
    {:else if choice.grant?.state === "granted"}
      {t("user.choice.granted_on", { when: date(choice.grant.occurredAt) })}
    {:else if choice.grant?.state === "withdrawn"}
      {t("user.choice.withdrawn_on", { when: date(choice.grant.occurredAt) })}
    {:else if choice.grant?.state === "objected"}
      {t("user.choice.objected_on", { when: date(choice.grant.occurredAt) })}
    {:else}
      {t("user.choice.undecided")}
    {/if}
    {#if consent && blockedText}{blockedText}{/if}
  </p>
  {#if note}
    <p class="notice warn" role="alert" data-testid="choice-note">{note}</p>
  {/if}
  {#if canObject || canErase}
    <div class="row">
      {#if canObject}
        <button
          type="button"
          class="button small"
          data-testid="object"
          onclick={() => (objecting = true)}>{t("user.choice.object_action")}</button
        >
      {/if}
      {#if canErase}
        <button
          type="button"
          class="button small quiet"
          data-testid="erase-purpose"
          onclick={() => (erasing = true)}>{t("user.choice.erase_action")}</button
        >
      {/if}
    </div>
  {/if}
</article>

{#if onobject}
  <Confirm
    bind:open={objecting}
    title={t("user.choice.object_confirm_title")}
    confirm={t("user.choice.object_action")}
    onconfirm={onobject}
  >
    {t("user.choice.object_confirm_text")}
  </Confirm>
{/if}
{#if onerase}
  <Confirm
    bind:open={erasing}
    title={t("user.choice.erase_confirm_title")}
    confirm={t("user.choice.erase_action")}
    danger
    onconfirm={onerase}
  >
    {t("user.choice.erase_confirm_text")}
  </Confirm>
{/if}
