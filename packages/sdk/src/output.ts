/**
 * Outputs: responses, outbound requests and logs. Labelled data leaves through these functions
 * only where its declarations allow it.
 */
import {
  consentRequiredProblem,
  declarationNotOfferedProblem,
  GATE_WELL_KNOWN,
  matchesHostPattern,
  problem,
  PROBLEM_CONTENT_TYPE,
  type Problem,
} from "@consentedge/schema";
import { decide } from "./decide.ts";
import { requireFrame } from "./declaration.ts";
import { LabelError } from "./errors.ts";
import { hostTarget, keepHoldings, NO_REF, requireRef, scopeOwner } from "./holdings.ts";
import { isLabelled, reveal, type Labelled } from "./labelled.ts";
import { Refused } from "./refused.ts";
import { currentScope } from "./scope.ts";

/** Plain data a response may carry as it is: JSON without labelled values and without refusals. */
export type Plain =
  | string
  | number
  | boolean
  | null
  | readonly Plain[]
  | { readonly [key: string]: Plain };

function problemResponse(body: Problem, init?: ResponseInit): Response {
  const headers = new Headers(init?.headers);
  headers.set("content-type", PROBLEM_CONTENT_TYPE);
  return new Response(JSON.stringify(body), { status: body.status, headers });
}

/**
 * The response for a refusal, as a problem (protocol §1, §12): `consent_required` (403) with the
 * declaration and the path of the consent page; `declaration_not_offered` (503) when no approved
 * policy version offers the declaration; `not_found` (404) where the declaration does not apply
 * in the party's jurisdiction or outside its zones. The problem carries the `reason`.
 */
export function respondRefused(refused: Refused, init?: ResponseInit): Response {
  const extensions = { reason: refused.reason };
  if (refused.reason === "declaration_not_offered") {
    return problemResponse(
      { ...declarationNotOfferedProblem([refused.declaration]), ...extensions },
      init,
    );
  }
  // Outside its zones a declaration is not available, like one outside its jurisdiction
  // (protocol §8, "Zones").
  if (refused.reason === "not_in_jurisdiction" || refused.reason === "outside_zone") {
    return problemResponse(
      problem("not_found", {
        detail:
          refused.reason === "outside_zone"
            ? "This is not available on this part of the site."
            : "This is not available where you are.",
        extensions: { ...extensions, declarations: [refused.declaration] },
      }),
      init,
    );
  }
  return problemResponse(
    { ...consentRequiredProblem([refused.declaration], GATE_WELL_KNOWN.consent), ...extensions },
    init,
  );
}

/**
 * Builds a response from a value. A labelled value is sent only if the current party is entitled
 * to every declaration it is labelled with; otherwise the response is the refusal
 * (`respondRefused`). A string is sent as text, anything else as JSON. Plain data is sent as it
 * is. A `Refused` is not accepted: decide what to answer with `isRefused` first.
 */
export async function respond(
  value: Labelled<unknown, string> | Plain,
  init?: ResponseInit,
): Promise<Response> {
  const scope = currentScope();
  let raw: unknown = value;
  if (isLabelled(value)) {
    for (const label of value.labels) {
      const decision = await decide(scope, label);
      if (!decision.entitled) {
        return respondRefused(
          new Refused(label, decision.reason as never, decision.dependency),
          init,
        );
      }
    }
    for (const label of value.labels) scope.processed.add(label);
    raw = reveal(value);
  }
  const headers = new Headers(init?.headers);
  if (typeof raw === "string") {
    if (!headers.has("content-type")) headers.set("content-type", "text/plain; charset=utf-8");
    return new Response(raw, { ...init, headers });
  }
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return new Response(JSON.stringify(raw), { ...init, headers });
}

/**
 * An outbound request, from inside the code of a declaration. The host must match a host pattern
 * of that declaration (protocol §3, `hosts`); otherwise it throws a `LabelError`. The response
 * is returned as it is: it is inside the declaration's code, and what the code returns is
 * labelled with the declaration.
 *
 * The party of the request then has a holding at that host (protocol §7). `options.ref` is the
 * app's reference for what the recipient now holds, such as the ID the recipient knows the
 * record by. It is an identifier, never the value. With it a deletion task can say what to
 * delete there.
 */
export async function outbound(
  url: string | URL,
  init?: RequestInit,
  options: { ref?: string } = {},
): Promise<Response> {
  const frame = requireFrame("An outbound request");
  const scope = currentScope();
  const { inst } = scope;
  const ref = options.ref === undefined ? NO_REF : requireRef(options.ref);
  const target = new URL(url);
  const patterns = inst.declarations.get(frame.declaration)?.hosts ?? [];
  if (!patterns.some((pattern) => matchesHostPattern(pattern, target.hostname))) {
    throw new LabelError(
      "undeclared_host",
      `Declaration ${frame.declaration} lists no host pattern for this outbound request`,
      [frame.declaration],
    );
  }
  const subject = scopeOwner(scope);
  const host = hostTarget(target.hostname);
  if (subject !== undefined && host !== undefined) {
    await keepHoldings(inst, [{ subject, declaration: frame.declaration, target: host, ref }]);
  }
  const send = inst.options.outboundFetch ?? fetch;
  return send(target.href, init);
}

/** What a log line may carry beside its event name. */
export type LogFields = Readonly<
  Record<string, string | number | boolean | null | Labelled<unknown, string>>
>;

/**
 * Writes one structured log line. No declaration allows labelled data in a log: a labelled value
 * is written as its labels (`[labelled account]`), never as its content.
 */
export function log(event: string, fields: LogFields = {}): void {
  // oxlint-disable-next-line no-console -- this is the app's log output
  console.log(JSON.stringify({ event, ...fields }));
}
