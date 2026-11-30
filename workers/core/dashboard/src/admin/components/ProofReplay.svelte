<script lang="ts">
  /**
   * Replays the stored interaction of a proof of consent over the page it happened on
   * (protocol §7): the window as it was scrolled, the way of the pointer or touch, the pressed
   * button with its text within its boundaries, where the policy ended, and where the press
   * landed. The drawing is to scale, in the page's own coordinates.
   */
  import type { ConsentProof, TraceSample } from "@consentedge/schema";
  import { t } from "../../shared/i18n/locale.svelte.ts";
  import {
    polyline,
    replayExtent,
    replayFrame,
    seconds,
    viewportRect,
  } from "../../shared/lib/replay.ts";

  interface Props {
    proof: ConsentProof;
    /** The decoded trace. */
    samples: readonly TraceSample[];
  }
  let { proof, samples }: Props = $props();

  const SPEEDS = [1, 4, 16] as const;

  const extent = $derived(replayExtent(proof, samples));
  const duration = $derived(Math.max(proof.pressedAt, samples.at(-1)?.t ?? 0));
  // The replay opens at its end: the press, with the whole way that led to it.
  // svelte-ignore state_referenced_locally
  let time = $state(duration);
  let playing = $state(false);
  let speed = $state<number>(1);
  let stage: HTMLDivElement | undefined = $state();

  const frame = $derived(replayFrame(samples, time));
  const view = $derived(viewportRect(frame.scroll, proof.viewport));
  const rect = $derived(proof.button.rect);
  const unit = $derived(extent.width / 100);
  const landed = $derived(proof.landing !== null && time >= proof.pressedAt);

  $effect(() => {
    if (!playing) return;
    let last = performance.now();
    let handle = requestAnimationFrame(function step(now) {
      time = Math.min(duration, time + (now - last) * speed);
      last = now;
      if (time >= duration) playing = false;
      else handle = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(handle);
  });

  // The drawing follows the window of the recording, as the page did.
  $effect(() => {
    if (!stage) return;
    const scale = stage.clientWidth / extent.width;
    stage.scrollTop = Math.max(0, view.y * scale - 16);
  });

  function play(): void {
    if (time >= duration) time = 0;
    playing = true;
  }
</script>

<div class="stack" data-testid="proof-replay">
  <div class="replay-stage" bind:this={stage}>
    <svg
      class="replay"
      viewBox={`0 0 ${extent.width} ${extent.height}`}
      role="img"
      aria-label={t("proof.replay.label", { text: proof.button.text })}
    >
      <rect class="replay-page" x="0" y="0" width={extent.width} height={extent.height} />
      {#if proof.policyEnd !== null}
        <line
          class="replay-end"
          x1="0"
          x2={extent.width}
          y1={proof.policyEnd}
          y2={proof.policyEnd}
        />
        <text class="replay-note" x={unit} y={proof.policyEnd - unit * 0.8} font-size={unit * 1.6}
          >{t("proof.replay.policy_end")}</text
        >
      {/if}
      <rect
        class="replay-viewport"
        x={view.x}
        y={view.y}
        width={view.width}
        height={view.height}
      />
      <text
        class="replay-note"
        x={view.x + unit}
        y={view.y + unit * 2.2}
        font-size={unit * 1.6}>{t("proof.replay.window")}</text
      >
      <rect
        class={["replay-button", landed ? "pressed" : ""]}
        data-testid="replay-button"
        x={rect.x}
        y={rect.y}
        width={rect.width}
        height={rect.height}
        rx={unit * 0.4}
      />
      <text
        class="replay-button-text"
        x={rect.x + rect.width / 2}
        y={rect.y + rect.height / 2}
        font-size={Math.max(unit, Math.min(rect.height * 0.42, (rect.width / Math.max(4, proof.button.text.length)) * 1.6))}
        text-anchor="middle"
        dominant-baseline="central">{proof.button.text}</text
      >
      {#if frame.path.length > 1}
        <polyline class="replay-path" points={polyline(frame.path)} />
      {/if}
      {#if frame.pointer}
        <circle
          class={["replay-pointer", frame.pressed ? "pressed" : ""]}
          cx={frame.pointer.x}
          cy={frame.pointer.y}
          r={unit * 0.7}
        />
      {/if}
      {#if landed && proof.landing}
        <circle
          class="replay-landing"
          data-testid="replay-landing"
          cx={proof.landing.x}
          cy={proof.landing.y}
          r={unit * 1.3}
        />
      {/if}
    </svg>
  </div>

  <div class="row">
    {#if playing}
      <button type="button" class="button small" onclick={() => (playing = false)}
        >{t("proof.replay.pause")}</button
      >
    {:else}
      <button type="button" class="button small primary" onclick={play}
        >{t("proof.replay.play")}</button
      >
    {/if}
    <div class="field grow">
      <label for="replay-time" class="visually-hidden">{t("proof.replay.time")}</label>
      <input
        id="replay-time"
        class="plain"
        type="range"
        min="0"
        max={duration}
        step="1"
        bind:value={time}
        oninput={() => (playing = false)}
        aria-valuetext={t("proof.replay.at", {
          now: seconds(time),
          total: seconds(duration),
        })}
      />
    </div>
    <span class="small nowrap" data-testid="replay-clock"
      >{t("proof.replay.at", { now: seconds(time), total: seconds(duration) })}</span
    >
    <div class="field">
      <label for="replay-speed" class="visually-hidden">{t("proof.replay.speed")}</label>
      <select id="replay-speed" bind:value={speed}>
        {#each SPEEDS as factor (factor)}
          <option value={factor}>{factor}×</option>
        {/each}
      </select>
    </div>
  </div>
  <ul class="tags small" aria-label={t("proof.replay.legend")}>
    <li><span class="swatch of-viewport"></span> {t("proof.replay.window")}</li>
    <li><span class="swatch of-button"></span> {t("proof.replay.button")}</li>
    <li><span class="swatch of-path"></span> {t("proof.replay.path")}</li>
    <li><span class="swatch of-landing"></span> {t("proof.replay.landing")}</li>
    <li><span class="swatch of-end"></span> {t("proof.replay.policy_end")}</li>
  </ul>
  <p class="small muted">
    {t("proof.replay.state", {
      samples: frame.index,
      total: samples.length,
      scroll: frame.scroll.y,
      keys: frame.keys,
    })}
  </p>
</div>
