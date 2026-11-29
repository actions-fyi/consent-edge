/**
 * Defining and running processors.
 *
 * Before `run`: the label of every input must permit the processor's purpose (the runtime twin
 * of the compile-time check), and every subject in the input labels must be entitled to it.
 * After `run`: the output carries the join of the input labels and the processor's ID.
 */
import { NameSchema, type SubjectId } from "@consentedge/schema";
import * as v from "valibot";
import { FlowError } from "./errors.ts";
import { isCohort, join, listedSubjects, withLineage, type Label } from "./label.ts";
import { isLabelled, reveal, seal, type AnyLabelled, type Labelled } from "./labelled.ts";
import { lower } from "./lowering.ts";
import type { ManifestIndex } from "./manifest-index.ts";
import type { Processor, SinkContext } from "./processor-types.ts";
import type { Runtime } from "./runtime.ts";

/** A processor definition before it is checked against the manifest. */
export type LooseSpec = Omit<Processor<never, string, unknown>, "output" | "sink" | "lowers"> & {
  readonly output?: string;
  readonly sink?: string;
  readonly lowers?: unknown;
};

/**
 * Checks a definition against the manifest and returns the processor. The same rules the types
 * enforce, repeated at module load so that a cast cannot define a processor the manifest does
 * not cover.
 */
export function checkedProcessor(index: ManifestIndex, spec: LooseSpec): LooseProcessor {
  const { id, purpose, input, output, sink } = spec;
  const lowers = spec.lowers as LooseProcessor["lowers"];
  const fail = (message: string): never => {
    throw new FlowError("definition_invalid", `Processor ${id}: ${message}`);
  };
  if (!index.hasPurpose(purpose)) fail(`the manifest has no purpose ${purpose}`);
  if (!v.is(NameSchema, id)) fail("the ID is not a lowercase name");
  for (const item of output === undefined
    ? Object.values(input)
    : [...Object.values(input), output]) {
    if (!index.purposeHasItem(purpose, item)) fail(`${purpose} does not declare ${item}`);
  }
  if (sink !== undefined && !index.purposeHasRecipient(purpose, sink)) {
    fail(`${purpose} does not declare the recipient ${sink}`);
  }
  const listed = index.lowering(id);
  if (lowers !== undefined && listed !== lowers.to) {
    fail(`the manifest does not list it as lowering to ${lowers.to}`);
  }
  if (lowers === undefined && listed !== undefined) {
    fail("the manifest lists it as a lowering processor, but it declares no lowering");
  }
  return Object.freeze({ id, purpose, input, output, sink, lowers, run: spec.run });
}

type LooseProcessor = Processor<never, string, unknown>;

function mustPermit(processor: LooseProcessor, name: string, item: string, label: Label): void {
  if (!label.purposes.includes(processor.purpose)) {
    throw new FlowError(
      "purpose_not_permitted",
      `Processor ${processor.id}: input ${name} may not be used for ${processor.purpose}`,
    );
  }
  if (!label.categories.includes(item)) {
    throw new FlowError(
      "item_not_carried",
      `Processor ${processor.id}: input ${name} does not carry ${item}`,
    );
  }
  if (isCohort(label.subjects) && label.class === "personal") {
    throw new FlowError(
      "cohort_not_checkable",
      `Processor ${processor.id}: input ${name} is personal data of a cohort; its subjects cannot be checked`,
    );
  }
}

async function unentitled(
  runtime: Runtime,
  purpose: string,
  label: Label,
): Promise<readonly SubjectId[]> {
  const subjects = listedSubjects(label);
  if (subjects.length === 0) return subjects;
  const decisions = await Promise.all(
    subjects.map((subject) => runtime.entitled(subject, purpose)),
  );
  return decisions.every(Boolean) ? [] : subjects.filter((_, i) => !decisions[i]);
}

function sinkContext(runtime: Runtime, processor: LooseProcessor): SinkContext {
  const { sink } = processor;
  if (sink === undefined) {
    const refuse = (): never => {
      throw new FlowError("recipient_not_declared", `Processor ${processor.id} declares no sink`);
    };
    return { fetch: refuse };
  }
  const hosts = runtime.recipients[sink] ?? [];
  return {
    fetch(input, init) {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      if (url.protocol !== "https:" || !hosts.includes(url.hostname)) {
        throw new FlowError(
          "recipient_not_declared",
          `Processor ${processor.id}: ${url.hostname} is not a host of the recipient ${sink}`,
        );
      }
      return runtime.fetch(input, init);
    },
  };
}

/**
 * Runs a processor. Returns the labelled output, or `undefined` if the run was skipped because a
 * subject of a single-record input is not entitled to the purpose. For list inputs, records of
 * unentitled subjects are left out and the processor runs on the rest. Skips are recorded.
 */
export async function execute(
  runtime: Runtime,
  processor: LooseProcessor,
  args: Readonly<Record<string, AnyLabelled | readonly AnyLabelled[]>>,
): Promise<Labelled<unknown, string> | undefined> {
  const raw: Record<string, unknown> = {};
  const labels: Label[] = [];
  const skipped = new Set<SubjectId>();
  let ran = true;

  for (const [name, item] of Object.entries(processor.input)) {
    const arg = args[name];
    if (isLabelled(arg)) {
      mustPermit(processor, name, item, arg.label);
      const missing = await unentitled(runtime, processor.purpose, arg.label);
      if (missing.length > 0) {
        ran = false;
        for (const subject of missing) skipped.add(subject);
        continue;
      }
      raw[name] = reveal(arg);
      labels.push(arg.label);
    } else if (Array.isArray(arg)) {
      const kept: unknown[] = [];
      for (const element of arg as readonly unknown[]) {
        if (!isLabelled(element)) {
          throw new FlowError("not_labelled", `Processor ${processor.id}: input ${name}`);
        }
        mustPermit(processor, name, item, element.label);
        const missing = await unentitled(runtime, processor.purpose, element.label);
        if (missing.length > 0) {
          for (const subject of missing) skipped.add(subject);
          continue;
        }
        kept.push(reveal(element));
        labels.push(element.label);
      }
      raw[name] = kept;
    } else {
      throw new FlowError("not_labelled", `Processor ${processor.id}: input ${name}`);
    }
  }

  if (!ran || labels.length === 0) {
    // Nothing entitled is left: no label to give an output, so nothing runs.
    runtime.record({
      processor: processor.id,
      purpose: processor.purpose,
      ran: false,
      subjects: [],
      skipped: [...skipped].toSorted(),
      sources: [],
    });
    return undefined;
  }

  const output = await processor.run(raw as never, sinkContext(runtime, processor));
  const joined = withLineage(join(labels, runtime.cohortThreshold), processor.id, processor.output);
  const label = processor.lowers ? lower(joined, processor.id, processor.lowers.to) : joined;
  runtime.record({
    processor: processor.id,
    purpose: processor.purpose,
    ran: true,
    subjects: joined.subjects,
    skipped: [...skipped].toSorted(),
    sources: joined.sources,
    ...(processor.lowers ? { lowered: processor.lowers.to } : {}),
  });
  return seal(output, label);
}
