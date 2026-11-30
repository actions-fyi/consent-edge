/** An app without a router: everything happens in the fetch handler. */
import { combine, readQuery, respond, withConsentedge } from "@consentedge/sdk";
import { Digest, greet, send, short } from "./steps.ts";

export default withConsentedge(() => ({}), {
  async fetch() {
    const name = readQuery("account", "name");
    const digest = new Digest();
    const greeting = await greet(name);
    const shortened = await short(greeting);
    const built = await digest.plain(name);
    const counted = await digest.chained(name);
    await send(shortened);
    return respond(combine([greeting, shortened, built, counted]));
  },
});
