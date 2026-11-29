import { defineConfig } from "drizzle-kit";

// Generates SQL migrations into ./drizzle from the schema. Core applies them itself at runtime
// (src/store/migrate.ts), so no database credentials are needed here.
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/store/schema.ts",
  out: "./drizzle",
});
