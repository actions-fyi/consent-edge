<script lang="ts">
  /** Asks before an action that cannot be taken back. Cancelling is the default. */
  import { AlertDialog } from "bits-ui";
  import type { Snippet } from "svelte";
  import { t } from "../i18n/locale.svelte.ts";
  import Problem from "./Problem.svelte";

  interface Props {
    open: boolean;
    title: string;
    /** The label of the button that goes ahead. */
    confirm: string;
    danger?: boolean;
    /** Does the work. The dialog closes when it succeeds and shows the error when it fails. */
    onconfirm: () => Promise<void> | void;
    children?: Snippet;
  }
  let {
    open = $bindable(),
    title,
    confirm,
    danger = false,
    onconfirm,
    children,
  }: Props = $props();

  let busy = $state(false);
  let error = $state<unknown>(undefined);

  $effect(() => {
    if (open) error = undefined;
  });

  async function go(): Promise<void> {
    busy = true;
    error = undefined;
    try {
      await onconfirm();
      open = false;
    } catch (caught) {
      error = caught;
    } finally {
      busy = false;
    }
  }
</script>

<AlertDialog.Root bind:open>
  <AlertDialog.Portal>
    <AlertDialog.Overlay class="overlay" />
    <AlertDialog.Content class="dialog">
      <AlertDialog.Title level={2}>{title}</AlertDialog.Title>
      <AlertDialog.Description>
        {#if children}{@render children()}{/if}
      </AlertDialog.Description>
      {#if error !== undefined}<Problem {error} />{/if}
      <div class="row end">
        <AlertDialog.Cancel class="button">{t("action.cancel")}</AlertDialog.Cancel>
        <button
          type="button"
          class={["button", danger ? "danger" : "primary"]}
          disabled={busy}
          onclick={() => void go()}>{confirm}</button
        >
      </div>
    </AlertDialog.Content>
  </AlertDialog.Portal>
</AlertDialog.Root>
