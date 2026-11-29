/**
 * The manifest rules that span members (protocol §3, "Rules").
 */
import * as v from "valibot";
import { parsePurpose } from "./identifiers.ts";
import { ManifestSchema, type Manifest } from "./manifest.ts";

/** Codes of the problems {@link validateManifest} reports. */
export type ManifestIssueCode =
  | "schema"
  | "duplicate_purpose"
  | "foreign_purpose"
  | "duplicate_store"
  | "unknown_purpose"
  | "derived_from_self"
  | "derivation_cycle"
  | "purpose_not_permitted_for_source"
  | "duplicate_lowering"
  | "duplicate_feature"
  | "undeclared_source"
  | "consent_without_section"
  | "stored_without_retention"
  | "item_not_stored_by_purpose";

/** One problem found in a manifest. */
export interface ManifestIssue {
  code: ManifestIssueCode;
  /** Errors make the manifest invalid; warnings do not. */
  severity: "error" | "warning";
  /** Where in the manifest, as a dotted path such as `stores.0.items.repo.summary`. */
  path: string;
  message: string;
}

/** The result of {@link validateManifest}. */
export type ManifestValidation =
  | { ok: true; manifest: Manifest; warnings: ManifestIssue[] }
  | { ok: false; errors: ManifestIssue[]; warnings: ManifestIssue[] };

/** The purposes a store's items name, without duplicates. */
export function storePurposes(store: Manifest["stores"][number]): Set<string> {
  return new Set(Object.values(store.items).flat());
}

function findCycle(start: string, sources: ReadonlyMap<string, readonly string[]>): boolean {
  const stack = [...(sources.get(start) ?? [])];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || visited.has(id)) continue;
    if (id === start) return true;
    visited.add(id);
    stack.push(...(sources.get(id) ?? []));
  }
  return false;
}

/**
 * Validates a manifest: its shape, then the rules of protocol §3.
 *
 * Errors:
 * - `schema`: the shape is wrong (`ManifestSchema`).
 * - `duplicate_purpose`, `duplicate_store`, `duplicate_lowering`, `duplicate_feature`: an ID
 *   appears twice.
 * - `foreign_purpose`: a declared purpose is neither `<app>/…` for the manifest's app nor `cat/…`.
 * - `unknown_purpose`: a store item or a feature names a purpose the manifest does not declare
 *   ("Every data item in a store names at least one purpose"; an empty list is a `schema` error).
 * - `stored_without_retention` (warning): a purpose stores data (a `store` operation, or a store
 *   item that names it) and declares no `retention`, so no retention can be enforced for it.
 * - `consent_without_section`: a purpose of the app whose instrument is `consent` names no
 *   section. A consent is given against a text, and its record links to that text; without one
 *   there is nothing to link to. Catalogue purposes (`cat/…`) are exempt: their text comes with
 *   the catalogue and is placed by the deployment.
 * - `derived_from_self`, `derivation_cycle`: a store derives from itself, directly or not.
 * - `purpose_not_permitted_for_source`: "A derived store's purposes must each be permitted for
 *   every source." A store is derived when it has `derivedFrom`. Its purposes are all purposes
 *   named by its items. A purpose is permitted for a source when the source is a store declared in
 *   this manifest and at least one of that store's items names the purpose.
 *
 * Warnings:
 * - `undeclared_source`: a `derivedFrom` entry is not a store declared in this manifest. The
 *   manifest then says nothing about what is permitted for it, and the rule is not checked for
 *   that source.
 * - `item_not_stored_by_purpose`: a store item names a purpose whose `data` does not list that
 *   item with the operation `store`.
 */
export function validateManifest(input: unknown): ManifestValidation {
  const parsed = v.safeParse(ManifestSchema, input);
  if (!parsed.success) {
    return {
      ok: false,
      warnings: [],
      errors: parsed.issues.map((issue) => ({
        code: "schema",
        severity: "error",
        path: v.getDotPath(issue) ?? "",
        message: issue.message,
      })),
    };
  }
  const manifest = parsed.output;
  const errors: ManifestIssue[] = [];
  const warnings: ManifestIssue[] = [];
  const error = (code: ManifestIssueCode, path: string, message: string): void => {
    errors.push({ code, severity: "error", path, message });
  };
  const warning = (code: ManifestIssueCode, path: string, message: string): void => {
    warnings.push({ code, severity: "warning", path, message });
  };

  const purposes = new Map<string, Manifest["purposes"][number]>();
  manifest.purposes.forEach((purpose, index) => {
    const path = `purposes.${index}.id`;
    if (purposes.has(purpose.id)) {
      error("duplicate_purpose", path, `Purpose ${purpose.id} is declared twice`);
    }
    purposes.set(purpose.id, purpose);
    const parts = parsePurpose(purpose.id);
    if (purpose.instrument === "consent" && purpose.section === undefined && !parts?.catalogue) {
      error(
        "consent_without_section",
        `purposes.${index}.section`,
        `Purpose ${purpose.id} asks for consent but names no section to consent to`,
      );
    }
    if (parts && !parts.catalogue && parts.app !== manifest.app) {
      error(
        "foreign_purpose",
        path,
        `Purpose ${purpose.id} does not belong to app ${manifest.app}`,
      );
    }
  });

  const stores = new Map<string, Manifest["stores"][number]>();
  manifest.stores.forEach((store, index) => {
    if (stores.has(store.id)) {
      error("duplicate_store", `stores.${index}.id`, `Store ${store.id} is declared twice`);
    }
    stores.set(store.id, store);
  });

  const kept = new Set(manifest.stores.flatMap((store) => Object.values(store.items).flat()));
  manifest.purposes.forEach((purpose, index) => {
    if (purpose.retention !== undefined) return;
    const stored = Object.values(purpose.data).some((operations) => operations.includes("store"));
    if (stored || kept.has(purpose.id)) {
      warning(
        "stored_without_retention",
        `purposes.${index}.retention`,
        `Purpose ${purpose.id} stores data but declares no retention: nothing limits how long it is kept`,
      );
    }
  });

  const sources = new Map<string, readonly string[]>(
    manifest.stores.map((store) => [store.id, store.derivedFrom ?? []]),
  );

  manifest.stores.forEach((store, index) => {
    for (const [item, itemPurposes] of Object.entries(store.items)) {
      const path = `stores.${index}.items.${item}`;
      for (const id of itemPurposes) {
        const purpose = purposes.get(id);
        if (!purpose) {
          error("unknown_purpose", path, `Store ${store.id} names undeclared purpose ${id}`);
        } else if (!purpose.data[item]?.includes("store")) {
          warning(
            "item_not_stored_by_purpose",
            path,
            `Purpose ${id} does not declare the operation "store" on ${item}`,
          );
        }
      }
    }

    const derivedFrom = store.derivedFrom ?? [];
    const path = `stores.${index}.derivedFrom`;
    if (derivedFrom.includes(store.id)) {
      error("derived_from_self", path, `Store ${store.id} derives from itself`);
    } else if (findCycle(store.id, sources)) {
      error("derivation_cycle", path, `Store ${store.id} is part of a derivation cycle`);
    }
    derivedFrom.forEach((sourceId, sourceIndex) => {
      const source = stores.get(sourceId);
      if (!source) {
        warning(
          "undeclared_source",
          `${path}.${sourceIndex}`,
          `Source ${sourceId} is not a declared store; permitted purposes are not checked for it`,
        );
        return;
      }
      if (sourceId === store.id) return;
      const permitted = storePurposes(source);
      for (const id of storePurposes(store)) {
        if (!permitted.has(id)) {
          error(
            "purpose_not_permitted_for_source",
            `${path}.${sourceIndex}`,
            `Purpose ${id} of derived store ${store.id} is not permitted for source ${sourceId}`,
          );
        }
      }
    });
  });

  const processors = new Set<string>();
  manifest.lowering.forEach((entry, index) => {
    if (processors.has(entry.processor)) {
      error(
        "duplicate_lowering",
        `lowering.${index}.processor`,
        `Lowering processor ${entry.processor} is declared twice`,
      );
    }
    processors.add(entry.processor);
  });

  const features = new Set<string>();
  (manifest.features ?? []).forEach((feature, index) => {
    if (features.has(feature.id)) {
      error("duplicate_feature", `features.${index}.id`, `Feature ${feature.id} is declared twice`);
    }
    features.add(feature.id);
    for (const id of feature.purposes) {
      if (!purposes.has(id)) {
        error(
          "unknown_purpose",
          `features.${index}.purposes`,
          `Feature ${feature.id} names undeclared purpose ${id}`,
        );
      }
    }
  });

  return errors.length > 0 ? { ok: false, errors, warnings } : { ok: true, manifest, warnings };
}
