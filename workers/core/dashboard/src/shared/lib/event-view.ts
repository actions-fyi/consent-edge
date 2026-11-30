/**
 * Events for display.
 */
import type { StoredEvent } from "@consentedge/schema";

/**
 * What an event is about, in one line of identifiers: the policy version and the declarations
 * allowed (`+`) and not allowed (`−`) of a consent, the declarations of a withdrawal, the visitor
 * and the carried declarations of a merge, or the request. Events carry no free text, so nothing
 * here can be personal beyond the IDs.
 */
export function eventDetail(event: StoredEvent): string {
  const parts: string[] = [];
  if (event.type === "consent") {
    const granted = new Set(event.granted);
    parts.push(`v${event.version}`);
    for (const id of Object.keys(event.offered).toSorted()) {
      parts.push(`${granted.has(id) ? "+" : "−"}${id}`);
    }
  } else if (event.type === "withdrawn") {
    parts.push(...event.declarations.map((id) => `−${id}`));
  } else if (event.type === "merged") {
    parts.push(
      event.from,
      ...Object.keys(event.carried)
        .toSorted()
        .map((id) => `+${id}`),
    );
  } else {
    parts.push(`#${event.request.slice(0, 8)}`);
    if (event.type === "request_erasure" && event.declaration !== undefined) {
      parts.push(event.declaration);
    }
  }
  return parts.join(" · ");
}
