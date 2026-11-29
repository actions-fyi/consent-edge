<script lang="ts">
  /**
   * An on/off switch that asks before it changes: `onchange` does the work, and the switch shows
   * the new state only once that succeeded. Switching off is the same control and the same single
   * action as switching on. While a change is under way further changes are ignored; the switch is
   * not disabled meanwhile, so it keeps the keyboard focus.
   */
  import { Switch } from "bits-ui";
  import { t } from "../i18n/locale.svelte.ts";

  interface Props {
    checked: boolean;
    /** The accessible name of the switch. */
    label: string;
    /** ID of an element that describes what the switch decides. */
    describedby?: string | undefined;
    disabled?: boolean;
    /** Texts for the two states. */
    onText?: string;
    offText?: string;
    /** Applies the change. Rejecting leaves the switch as it was. */
    onchange: (next: boolean) => Promise<void> | void;
  }
  let {
    checked,
    label,
    describedby,
    disabled = false,
    onText = t("state.on"),
    offText = t("state.off"),
    onchange,
  }: Props = $props();

  let busy = $state(false);

  async function change(next: boolean): Promise<void> {
    if (busy || next === checked) return;
    busy = true;
    try {
      await onchange(next);
    } catch {
      // The caller shows why; the switch stays as it was.
    } finally {
      busy = false;
    }
  }
</script>

<span class="switch-row">
  <Switch.Root
    class="switch"
    bind:checked={() => checked, (next) => void change(next)}
    {disabled}
    aria-busy={busy}
    aria-label={label}
    aria-describedby={describedby}
  >
    <Switch.Thumb class="switch-thumb" />
  </Switch.Root>
  <span class="switch-state" aria-hidden="true">{checked ? onText : offText}</span>
</span>
