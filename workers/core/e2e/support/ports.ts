/** Where the end-to-end environment listens. Both can be moved with environment variables. */
export const CORE_PORT = Number(process.env["E2E_CORE_PORT"] ?? 8795);
export const STUB_PORT = Number(process.env["E2E_STUB_PORT"] ?? 8796);

/** Core, as the browser and the tests reach it. */
export const CORE_ORIGIN = `http://localhost:${CORE_PORT}`;
/** The stand-in for everything outside core: the identity providers and the app. */
export const STUB_ORIGIN = `http://localhost:${STUB_PORT}`;

/** The audience the admin sign-in issues tokens for. */
export const ADMIN_AUDIENCE = "e2e-admin";
