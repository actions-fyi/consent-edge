/** Where the end-to-end environment listens. Each can be moved with an environment variable. */
export const GATE_PORT = Number(process.env["E2E_GATE_PORT"] ?? 8785);
export const CORE_PORT = Number(process.env["E2E_GATE_CORE_PORT"] ?? 8786);
export const ORIGIN_PORT = Number(process.env["E2E_GATE_ORIGIN_PORT"] ?? 8787);

/** The site, as the browser reaches it: the middleware. */
export const SITE_ORIGIN = `http://localhost:${GATE_PORT}`;
/** The double of core. */
export const CORE_ORIGIN = `http://localhost:${CORE_PORT}`;
/** The test origin: the app behind the middleware. The browser never talks to it. */
export const APP_ORIGIN = `http://localhost:${ORIGIN_PORT}`;
