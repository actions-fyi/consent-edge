/** Declaration code of the page measurement, and a helper that the routes call through. */
import { declaration, type Labelled } from "@consentedge/sdk";
import { pageViews } from "./stores.ts";

export const track = declaration("performance-tracking")(
  (visitor: string | null, path: string) => ({
    user_id: visitor ?? "",
    path,
    seen_at: Date.now(),
  }),
);

/** A plain function in another module: the analysis follows the value through it. */
export async function recordView(visitor: Labelled<string | null, string>, path: string) {
  const view = await track(visitor, path);
  return pageViews.insert(view);
}
