/** Where the end-to-end environment listens. The ports can be moved with environment variables. */
const port = (name: string, fallback: number): number => Number(process.env[name] ?? fallback);

export const CORE_PORT = port("E2E_APP_CORE_PORT", 8797);
export const APP_PORT = port("E2E_APP_PORT", 8798);
export const ISSUER_PORT = port("E2E_APP_ISSUER_PORT", 8799);

/** Core, the example app, and the stand-in for the two identity providers. */
export const CORE_ORIGIN = `http://127.0.0.1:${CORE_PORT}`;
export const APP_ORIGIN = `http://127.0.0.1:${APP_PORT}`;
export const ISSUER_ORIGIN = `http://127.0.0.1:${ISSUER_PORT}`;

/** The audience the admin sign-in issues tokens for. */
export const ADMIN_AUDIENCE = "e2e-admin";
/** The repository the app's manifests come from, and the ref that may submit them. */
export const REPOSITORY = "example/shop";
export const MAIN_REF = "refs/heads/main";
export const PULL_REQUEST_REF = "refs/pull/7/merge";
/** The privacy contact, and an administrator who is not. */
export const PRIVACY_CONTACT = "privacy@example.org";
export const OTHER_ADMIN = "ops@example.org";
