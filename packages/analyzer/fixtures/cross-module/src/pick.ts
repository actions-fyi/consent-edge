/** A step that keeps labels, in a module of its own. */
import { field } from "./sdk.ts";

export const pick = <T extends { email: unknown }>(row: T) => field(row, "email");
