/**
 * The example's stand-in for the app's local grant state: a table of (subject, purpose) pairs
 * that are entitled. A real app evaluates protocol section 8 from its synced events.
 */

/** True if the grants table entitles `subject` to `purpose`. */
export async function isEntitled(
  db: D1Database,
  subject: string,
  purpose: string,
): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS entitled FROM grants WHERE subject = ?1 AND purpose = ?2 LIMIT 1")
    .bind(subject, purpose)
    .first<{ entitled: number }>();
  return row !== null;
}
