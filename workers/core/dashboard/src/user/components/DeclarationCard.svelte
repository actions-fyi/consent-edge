<script lang="ts">
  /**
   * One declaration in the privacy portal. The text of its block, which is what the person
   * consents to, stands next to the switch. One switch allows and withdraws, each with a single
   * press and no dialog: withdrawing is exactly as easy as allowing. A press that allows hands
   * the button and the text to the view, which makes the proof of consent from them.
   */
  import Confirm from "../../shared/components/Confirm.svelte";
  import Markdown from "../../shared/components/Markdown.svelte";
  import Toggle from "../../shared/components/Toggle.svelte";
  import type { DeletionGuidance } from "@consentedge/schema";
  import { date, t } from "../../shared/i18n/locale.svelte.ts";
  import type { ChoiceDeclaration } from "../api.ts";
  import { blockText, choiceState, switchView } from "../choice-view.ts";
  import Guidance from "./Guidance.svelte";

  /** What a press that allows is made of: the pressed button, its text, and the block's text. */
  export interface Press {
    button: Element;
    text: string;
    policy: Element | null;
    /** True when the browser reports the press as made without a pointer. */
    withoutPointer: boolean;
  }

  interface Props {
    declaration: ChoiceDeclaration;
    /** Whether the session may allow and withdraw for the party. */
    mayConsent: boolean;
    /** When the party's grant was given, if it has one. */
    since?: string | undefined;
    /** The titles of the declarations this one depends on that are not allowed. */
    needs?: readonly string[];
    /** Something to tell the person about their last press. */
    note?: string | undefined;
    /** What is left for the person to delete themselves after a withdrawal or an erasure. */
    guidance?: readonly DeletionGuidance[];
    onallow: (press: Press) => Promise<void>;
    onwithdraw: () => Promise<void>;
    /** Files an erasure request for the data of this declaration alone. */
    onerase?: (() => Promise<void>) | undefined;
  }
  let {
    declaration,
    mayConsent,
    since,
    needs = [],
    note,
    guidance = [],
    onallow,
    onwithdraw,
    onerase,
  }: Props = $props();

  const text = $derived(blockText(declaration));
  const view = $derived(switchView(declaration, mayConsent));
  const choice = $derived(choiceState(declaration));
  const id = $derived(`declaration-${declaration.id}`);
  const name = $derived(t("user.choice.switch", { title: text.title }));

  let host: HTMLElement | undefined = $state();
  let block: HTMLElement | undefined = $state();
  let erasing = $state(false);
  /** `detail` of the last click on the switch: 0 for a press without a pointer. */
  let detail = 1;

  async function change(next: boolean): Promise<void> {
    if (!next) return onwithdraw();
    const button = host?.querySelector("button");
    if (!button) return;
    await onallow({ button, text: name, policy: block ?? null, withoutPointer: detail === 0 });
  }
</script>

<article
  class="card choice"
  aria-labelledby={`${id}-title`}
  data-declaration={declaration.id}
  data-state={declaration.optional ? choice : "required"}
>
  <div class="choice-text stack tight" id={`${id}-text`} bind:this={block}>
    <h3 id={`${id}-title`}>{text.title}</h3>
    {#if text.body.length > 0}
      <Markdown blocks={text.body} level={4} />
    {:else}
      <p class="muted">{t("user.choice.no_text")}</p>
    {/if}
    {#if declaration.zones.length > 0}
      <p class="small muted" data-testid="choice-zones">
        {declaration.optional ? t("user.choice.zones") : t("user.choice.zones_required")}
        {#each declaration.zones as zone, index (zone)}{index > 0 ? ", " : " "}<code>{zone}</code
          >{/each}
      </p>
    {/if}
  </div>
  <div class="choice-control stack tight">
    {#if view}
      <span
        bind:this={host}
        onclickcapture={(event) => {
          detail = event.detail;
        }}
        role="presentation"
      >
        <Toggle
          checked={view.on}
          label={name}
          describedby={`${id}-text ${id}-state`}
          disabled={view.blocked !== null}
          onText={t("user.choice.on")}
          offText={t("user.choice.off")}
          onchange={change}
        />
      </span>
      <p class="small" id={`${id}-state`} data-testid="choice-state">
        {#if declaration.gpcRefused}
          {t("user.choice.gpc")}
        {:else if choice === "granted" && since}
          {t("user.choice.state.granted_on", { when: date(since) })}
        {:else}
          {t(`user.choice.state.${choice}`)}
        {/if}
        {#if view.blocked}{" "}{t(`user.blocked.${view.blocked}`)}{/if}
      </p>
      {#if needs.length > 0 && view.on}
        <p class="small notice warn" role="note">
          {t("user.choice.needs", { titles: needs.join(", ") })}
        </p>
      {/if}
      {#if note}<p class="small notice" role="status">{note}</p>{/if}
      <Guidance {guidance} />
      {#if onerase}
        <div>
          <button type="button" class="button small quiet" onclick={() => (erasing = true)}
            >{t("user.choice.erase_action")}</button
          >
        </div>
      {/if}
    {:else}
      <span class="badge">{t("user.choice.always")}</span>
      <p class="small muted" id={`${id}-state`}>{t("user.choice.required")}</p>
    {/if}
  </div>
</article>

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
