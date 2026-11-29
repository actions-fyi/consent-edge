import { expect, test } from "vitest";
import { protocolVersion } from "../src/index.ts";

test("implements protocol version 0", () => {
  expect(protocolVersion).toBe(0);
});
