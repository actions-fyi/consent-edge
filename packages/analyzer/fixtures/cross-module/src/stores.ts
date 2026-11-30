/** The store of the app. */
import { table, text } from "@consentedge/sdk";

export const users = table("DB", "users", {
  subject: { column: "id", kind: "person" },
  columns: { id: text("account", "not null"), email: text("account") },
});
