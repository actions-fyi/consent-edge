import { exports } from "cloudflare:workers";
import { expect, test } from "vitest";

test("the demo Worker answers in workerd", async () => {
  expect(navigator.userAgent).toBe("Cloudflare-Workers");
  const response = await exports.default.fetch("https://app.example/");
  expect(await response.json()).toEqual({ name: "consentedge-example-app", protocol: 0 });
});
