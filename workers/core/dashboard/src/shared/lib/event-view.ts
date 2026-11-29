/**
 * Events for display.
 */
import type { StoredEvent } from "@consentedge/schema";

/**
 * What an event is about, in one line: its purpose with revision, its document with revision, or
 * its request. Events carry no free text, so nothing here can be personal beyond the IDs.
 */
export function eventDetail(event: StoredEvent): string {
  const parts: string[] = [];
  if ("purpose" in event && event.purpose !== undefined) parts.push(event.purpose);
  if ("document" in event && event.document !== undefined) parts.push(event.document);
  if ("revision" in event && event.revision !== undefined) parts.push(`r${event.revision}`);
  if ("request" in event && event.request !== undefined)
    parts.push(`#${event.request.slice(0, 8)}`);
  return parts.join(" · ");
}
