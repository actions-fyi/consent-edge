<script lang="ts">
  /**
   * The proof of one consent (protocol §7): the stored interaction replayed over the button's
   * boundaries, the button's text, where the press landed, and the proof of read. Core verifies
   * the stored proof again each time it is shown; nothing here is taken on trust.
   */
  import Loaded from "../../shared/components/Loaded.svelte";
  import PageHead from "../../shared/components/PageHead.svelte";
  import { dateTime, label, t } from "../../shared/i18n/locale.svelte.ts";
  import { shortHash } from "../../shared/i18n/format.ts";
  import { seconds } from "../../shared/lib/replay.ts";
  import { resource } from "../../shared/lib/resource.svelte.ts";
  import { api, router } from "../app.svelte.ts";
  import ProofReplay from "../components/ProofReplay.svelte";

  let { app, id }: { app: string; id: string } = $props();

  // The view is created anew for each record, so the first values are the only ones.
  // svelte-ignore state_referenced_locally
  const inspection = resource(() => api.proof(app, id));
</script>

<PageHead title={t("proof.title")} lead={t("proof.lead")}>
  {#snippet actions()}
    <a class="button quiet" href={router.href("/records")}>{t("proof.back")}</a>
  {/snippet}
</PageHead>

<Loaded from={inspection}>
  {#snippet children(found)}
    {@const { proof, event } = found}
    {@const rect = found.button.rect}
    <section class="card stack" aria-labelledby="proof-verdict">
      <h2 id="proof-verdict">{t("proof.verdict")}</h2>
      {#if found.verification.ok}
        <p class="notice ok" role="status" data-testid="proof-verification">
          {t("proof.verified")}
        </p>
      {:else}
        <div class="notice danger" role="alert" data-testid="proof-verification">
          <div class="grow stack tight">
            <strong>{t("proof.not_verified")}</strong>
            <ul>
              {#each found.verification.failures as failure (failure)}
                <li>{label("proof.failure", failure)}</li>
              {/each}
            </ul>
          </div>
        </div>
      {/if}
      <dl class="facts">
        <dt>{t("proof.receipt")}</dt>
        <dd data-testid="proof-receipt">
          <span class={["badge", found.receipt.verified ? "ok" : "danger"]}
            >{found.receipt.verified ? t("proof.receipt_ok") : t("proof.receipt_bad")}</span
          >
          {t(`proof.signer.${found.receipt.signer}`)}
          {#if found.receipt.reason}
            <span class="small muted">(<code>{found.receipt.reason}</code>)</span>
          {/if}
        </dd>
        <dt>{t("proof.surface")}</dt>
        <dd>{label("proof.surface", proof.surface)}</dd>
        <dt>{t("proof.record")}</dt>
        <dd><code title={found.id}>{shortHash(found.id, 16)}</code></dd>
        {#if event}
          <dt>{t("records.subject")}</dt>
          <dd><code>{event.subject}</code></dd>
          <dt>{t("records.occurred")}</dt>
          <dd>{dateTime(event.occurredAt)}</dd>
          {#if event.type === "consent"}
            <dt>{t("policy.version")}</dt>
            <dd>
              <a href={router.href(`/policy/${encodeURIComponent(app)}/${event.version}`)}
                >{t("policy.version_n", { number: event.version })}</a
              >
            </dd>
            <dt>{t("proof.granted")}</dt>
            <dd data-testid="proof-granted">
              {#each event.granted as declaration (declaration)}
                <code>{declaration}</code>{" "}
              {:else}
                {t("proof.none_granted")}
              {/each}
            </dd>
            <dt>{t("proof.declined")}</dt>
            <dd>
              {#each Object.keys(event.offered).filter((entry) => !event.granted.includes(entry)) as declaration (declaration)}
                <code>{declaration}</code>{" "}
              {:else}
                –
              {/each}
            </dd>
          {/if}
        {:else}
          <dt>{t("proof.record")}</dt>
          <dd>{t("proof.record_missing")}</dd>
        {/if}
      </dl>
    </section>

    <section class="card stack" aria-labelledby="proof-replay">
      <h2 id="proof-replay">{t("proof.replay.title")}</h2>
      <p class="small muted prose">{t("proof.replay.text")}</p>
      <ProofReplay {proof} samples={found.trace} />
    </section>

    <div class="form-grid">
      <section class="card stack" aria-labelledby="proof-button">
        <h2 id="proof-button">{t("proof.button")}</h2>
        <dl class="facts">
          <dt>{t("proof.button_text")}</dt>
          <dd data-testid="proof-button-text">“{found.button.text}”</dd>
          <dt>{t("proof.button_id")}</dt>
          <dd>{label("proof.button", found.button.id)}</dd>
          <dt>{t("proof.boundaries")}</dt>
          <dd data-testid="proof-boundaries">
            {t("proof.boundaries_value", {
              left: rect.x,
              right: rect.x + rect.width,
              top: rect.y,
              bottom: rect.y + rect.height,
            })}
          </dd>
          <dt>{t("proof.activation")}</dt>
          <dd>{label("proof.activation", proof.activation)}</dd>
          <dt>{t("proof.landing")}</dt>
          <dd data-testid="proof-landing">
            {#if found.landing === null}
              {t("proof.landing_none")}
            {:else}
              {t("proof.landing_value", { x: found.landing.x, y: found.landing.y })}
              <span class={["badge", found.landingWithinButton ? "ok" : "danger"]}
                >{found.landingWithinButton ? t("proof.landing_in") : t("proof.landing_out")}</span
              >
            {/if}
          </dd>
          <dt>{t("proof.pressed_at")}</dt>
          <dd>{t("proof.seconds", { seconds: seconds(proof.pressedAt) })}</dd>
        </dl>
      </section>

      <section class="card stack" aria-labelledby="proof-read">
        <h2 id="proof-read">{t("proof.read")}</h2>
        <p data-testid="proof-read-verdict">
          <span class={["badge", found.read.endReached ? "ok" : "warn"]}
            >{found.read.endReached ? t("proof.read_yes") : t("proof.read_no")}</span
          >
        </p>
        <dl class="facts">
          <dt>{t("proof.policy_end")}</dt>
          <dd>
            {found.read.policyEnd === null
              ? t("proof.policy_end_unknown")
              : t("proof.pixels", { value: found.read.policyEnd })}
          </dd>
          <dt>{t("proof.scrolled")}</dt>
          <dd>{t("proof.pixels", { value: found.read.maxScrollY })}</dd>
          <dt>{t("proof.viewport")}</dt>
          <dd>
            {t("proof.viewport_value", {
              width: proof.viewport.width,
              height: found.read.viewportHeight,
            })}
          </dd>
          <dt>{t("proof.shown_to")}</dt>
          <dd>{t("proof.pixels", { value: found.read.maxScrollY + found.read.viewportHeight })}</dd>
        </dl>
        <p class="small muted">{t("proof.read_text")}</p>
      </section>
    </div>

    <section class="card stack" aria-labelledby="proof-summary">
      <h2 id="proof-summary">{t("proof.summary")}</h2>
      <dl class="facts">
        <dt>{t("proof.duration")}</dt>
        <dd>{t("proof.seconds", { seconds: seconds(proof.summary.durationMs) })}</dd>
        <dt>{t("proof.inputs")}</dt>
        <dd>
          {proof.summary.inputs.map((input) => label("proof.input", input)).join(", ") || "–"}
        </dd>
        <dt>{t("proof.samples")}</dt>
        <dd data-testid="proof-samples">
          {t("proof.samples_value", {
            samples: proof.summary.samples,
            moves: proof.summary.pointerMoves,
            touches: proof.summary.touchMoves,
            scrolls: proof.summary.scrolls,
            keys: proof.summary.keys,
          })}
        </dd>
        <dt>{t("proof.longest_gap")}</dt>
        <dd>{t("proof.seconds", { seconds: seconds(proof.summary.longestGapMs) })}</dd>
        <dt>{t("proof.dropped")}</dt>
        <dd>{proof.dropped}</dd>
      </dl>
      <details>
        <summary>{t("proof.trace")}</summary>
        <div class="scroll-x">
          <table class="compact" data-testid="proof-trace">
            <thead>
              <tr>
                <th scope="col">{t("proof.trace_time")}</th>
                <th scope="col">{t("proof.trace_kind")}</th>
                <th scope="col">{t("proof.trace_where")}</th>
              </tr>
            </thead>
            <tbody>
              {#each found.trace as sample, index (index)}
                <tr>
                  <td>{seconds(sample.t)}</td>
                  <td>{label("proof.sample", sample.kind)}</td>
                  <td class="mono small">
                    {sample.kind === "k" ? label("proof.key", sample.key) : `${sample.x}, ${sample.y}`}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  {/snippet}
</Loaded>
