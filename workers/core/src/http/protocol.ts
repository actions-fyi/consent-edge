/**
 * The protocol header (protocol §1, §11): "Every request and response carries
 * `Consentedge-Protocol: 0`."
 */
import { isSupportedProtocol, PROTOCOL_HEADER, PROTOCOL_VERSION } from "@consentedge/schema";
import type { MiddlewareHandler } from "hono";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "./problem.ts";

/** Paths on which a request must name the protocol version. */
const API_PREFIX = "/v1/";

/**
 * Rejects requests that name a protocol version core does not speak, and puts the header on every
 * response. API requests (`/v1/…`) must carry the header. Elsewhere (key set, dashboards) it may
 * be absent, because browsers do not send it, but if present it must be a supported version.
 */
export function protocol(): MiddlewareHandler<CoreEnv> {
  return async (c, next) => {
    const value = c.req.header(PROTOCOL_HEADER);
    const acceptable =
      value === undefined ? !c.req.path.startsWith(API_PREFIX) : isSupportedProtocol(value);
    if (!acceptable) {
      throw new HttpProblem("unsupported_protocol_version", {
        detail:
          value === undefined
            ? `The ${PROTOCOL_HEADER} header is required.`
            : `This server speaks protocol version ${PROTOCOL_VERSION}.`,
        extensions: { supported: [PROTOCOL_VERSION] },
      });
    }
    await next();
    c.res.headers.set(PROTOCOL_HEADER, String(PROTOCOL_VERSION));
  };
}
