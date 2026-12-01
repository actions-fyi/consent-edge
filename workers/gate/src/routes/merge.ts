/**
 * The merge path (protocol §7, "Identity merge"): `GET` shows the merge prompt for the conflicts
 * core named; `POST` takes the answers, makes the consent that supersedes both sides, with its
 * own proof, and hands merge and answer to the outbox.
 */
import {
  hashProof,
  mergeAnswerRecord,
  RETURN_PARAMETER,
  toTimestamp,
  visitorClearCookie,
} from "@consentedge/schema";
import * as v from "valibot";
import { buildProof, CaptureSchema, MAX_SUBMISSION_LENGTH } from "../consent/capture.ts";
import { recordContext, RecordError, sealConsent, type ConsentAct } from "../consent/record.ts";
import { json, notRecorded, readBody, redirect, refuse, withCookies } from "../http.ts";
import { writeMergeState } from "../merge-state.ts";
import { send } from "../outbox.ts";
import { mergePage } from "../pages/merge-page.ts";
import type { Runtime } from "../runtime.ts";
import {
  fromThisSite,
  openSession,
  renderForSession,
  safeReturn,
  type Session,
} from "../session.ts";
import { issuePageToken } from "../consent/page-token.ts";
import { consentRequest, keepState, takeToken } from "./consent.ts";

const ids = v.pipe(v.array(v.string()), v.maxLength(256));

/** Valibot schema for the body the merge prompt posts. */
export const MergeSubmissionSchema = v.strictObject({
  button: v.literal("confirm"),
  selected: ids,
  return: v.exactOptional(v.string()),
  version: v.number(),
  offered: ids,
  /** The page token the prompt was served with. */
  token: v.pipe(v.string(), v.maxLength(4096)),
  capture: CaptureSchema,
});

/** The conflicts of the session's merge, if the user must be asked. */
function conflictsOf(session: Session) {
  const { party, visitor } = session.identity;
  const state = session.merge?.state;
  if (!party || !visitor || state?.status !== "conflict") return undefined;
  return { state, party, visitor };
}

async function show(session: Session): Promise<Response> {
  const returnTo = safeReturn(
    session.url.searchParams.get(RETURN_PARAMETER),
    session.runtime.config.siteOrigin,
  );
  const cookies = session.identity.setCookies;
  const merge = conflictsOf(session);
  const rendered = renderForSession(session);
  if (!merge || !rendered) return withCookies(redirect(returnTo, 302), cookies);
  const token = await issuePageToken(session, {
    surface: "merge_prompt",
    version: session.bundle?.version.number ?? 1,
    root: session.bundle?.version.root ?? "",
    offered: merge.state.conflicts.map((conflict) => conflict.declaration),
  });
  return withCookies(
    mergePage(session, rendered.view, merge.state.conflicts, returnTo, token),
    cookies,
  );
}

async function answer(session: Session): Promise<Response> {
  const { runtime, bundle, decisions } = session;
  if (!fromThisSite(session.request, runtime.config.siteOrigin)) {
    return refuse("forbidden", "The merge is confirmed on the page of this site");
  }
  const text = await readBody(session.request, MAX_SUBMISSION_LENGTH);
  let body: unknown;
  try {
    body = JSON.parse(text ?? "");
  } catch {
    return refuse("invalid_request", "Expected a JSON body");
  }
  const parsed = v.safeParse(MergeSubmissionSchema, body);
  if (!parsed.success) return refuse("invalid_request", "The submission is malformed");
  const submission = parsed.output;
  const merge = conflictsOf(session);
  const asked = merge?.state.conflicts.map((conflict) => conflict.declaration).toSorted() ?? [];
  if (
    !merge ||
    !bundle ||
    submission.version !== bundle.version.number ||
    submission.offered.toSorted().join("\n") !== asked.join("\n")
  ) {
    return refuse("conflict", "The merge is not the one the page showed");
  }
  if (submission.capture.button.id !== "confirm") {
    return refuse("invalid_request", "The recorded button is not the pressed one");
  }
  const taken = await takeToken(session, submission.token, submission.capture, {
    surface: "merge_prompt",
    version: bundle.version.number,
    root: bundle.version.root,
    offered: asked,
  });
  if (taken instanceof Response) return taken;
  const built = buildProof(submission.capture, "merge_prompt", taken);
  if (!built.ok) {
    return refuse("invalid_proof", "The recorded interaction does not verify", {
      failures: built.failures,
    });
  }
  const { party, visitor, state } = merge;
  const occurredAt = toTimestamp(runtime.now);
  let act: ConsentAct;
  try {
    act = await sealConsent(runtime, {
      bundle,
      // The confirmed answer is a new consent for the account that offers exactly the
      // conflicting declarations. Being the latest record, it supersedes both sides.
      record: mergeAnswerRecord({
        account: party.subject,
        conflicts: state.conflicts,
        answers: state.conflicts.map((conflict) => ({
          declaration: conflict.declaration,
          granted: submission.selected.includes(conflict.declaration),
        })),
        current: {
          number: bundle.version.number,
          root: bundle.version.root,
          declarations: bundle.declarations,
        },
        proof: await hashProof(built.proof),
        occurredAt,
        origin: "gate",
        context: recordContext(decisions, bundle.policy.locale),
      }),
      previous: party.state,
      proof: built.proof,
      carried: state.carry,
    });
  } catch (error) {
    if (error instanceof RecordError || error instanceof TypeError) {
      return refuse("forbidden", undefined, {
        code: error instanceof RecordError ? error.code : "invalid_answer",
      });
    }
    throw error;
  }
  // The answer is a consent record: it is on its way to core before it takes effect.
  const queued = await send(runtime.env, [
    {
      kind: "merge",
      request: {
        anonymous: visitor.subject,
        account: party.subject,
        occurredAt,
        answer: consentRequest(act),
      },
    },
  ]);
  if (!queued) return withCookies(notRecorded(), session.identity.setCookies);
  runtime.waitUntil(
    writeMergeState(runtime, visitor.subject, { status: "answered", account: party.subject }),
  );
  const response = json({ redirect: safeReturn(submission.return, runtime.config.siteOrigin) });
  return withCookies(response, [
    ...session.identity.setCookies,
    visitorClearCookie({ secure: runtime.config.secure }),
    await keepState(runtime, act),
  ]);
}

/** Answers the merge path. */
export async function mergeRoute(runtime: Runtime, request: Request): Promise<Response> {
  if (request.method === "GET" || request.method === "HEAD") {
    // The merge is about the party's choices on the site as a whole: no path.
    return show(await openSession(runtime, request, { path: undefined }));
  }
  if (request.method === "POST") {
    return answer(await openSession(runtime, request, { path: undefined }));
  }
  return refuse("invalid_request", "Expected GET or POST");
}
