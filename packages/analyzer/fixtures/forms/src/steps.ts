/** Every form of declaration code: the wrapper around three kinds of function, and the decorator. */
import {
  declaration,
  label,
  open,
  outbound,
  type Labelled,
  type StepResult,
} from "@consentedge/sdk";

/** The wrapper around an arrow function. */
export const greet = declaration("newsletter")((name: string) => `Hello ${name}`);

function shorten(text: string): string {
  return text.slice(0, 10);
}

/** The wrapper around a function declared elsewhere. */
export const short = declaration("newsletter")(shorten);

/** The wrapper around a function expression that sends data out. */
export const send = declaration("newsletter")(async function send(text: string) {
  const response = await outbound("https://mail.example/send", { method: "POST", body: text });
  return response.ok;
});

export class Digest {
  /** The decorator: labelled parameters, opened in the member. */
  @declaration("newsletter")
  build(name: Labelled<string, string>): StepResult<string, string> {
    return label(`Dear ${open(name)}`);
  }

  /** Declaration code that calls other declaration code and opens its result. */
  @declaration("newsletter")
  async chained(name: Labelled<string, string>): StepResult<number, string> {
    const greeting = await greet(name);
    return label(open(greeting).length);
  }

  /** A member without a marker that calls one with a marker. */
  plain(name: Labelled<string, string>): StepResult<string, string> {
    return this.build(name);
  }
}
