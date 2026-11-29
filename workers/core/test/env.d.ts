// Bindings that exist only in tests (see vitest.shared.ts).
declare namespace Cloudflare {
  interface Env {
    /** Private JWKs of the test apps, by app slug, as JSON. */
    TEST_APP_KEYS: string;
    /** Private RSA JWKs of the test identity providers `ci` and `admin`, as JSON. */
    TEST_OIDC_KEYS: string;
    /** How many subjects the benchmark loads (bench only). */
    BENCH_SUBJECTS?: string;
  }
}

// Vite's raw import, used to read wrangler.jsonc as text.
declare module "*?raw" {
  const text: string;
  export default text;
}
