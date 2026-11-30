/** The clean tracking code, with the opened value written to the console: the label is dropped there. */
import { declaration, type Labelled } from "@consentedge/sdk";
import { pageViews } from "./stores.ts";

export const track = declaration("performance-tracking")((visitor: string | null, path: string) => {
  // oxlint-disable-next-line no-console -- the fixture shows that the analysis finds it
  console.log("view", visitor, path);
  return { user_id: visitor ?? "", path, seen_at: Date.now() };
});

/** A plain function in another module: the analysis follows the value through it. */
export async function recordView(visitor: Labelled<string | null, string>, path: string) {
  const view = await track(visitor, path);
  return pageViews.insert(view);
}
