/** The clean newsletter code, with the global fetch in place of outbound: an input around the SDK. */
import { declaration, label, open, type Labelled, type StepResult } from "@consentedge/sdk";

export interface Draft {
  to: string;
  subject: string;
}

/** The wrapper form: plain parameters, opened by the SDK. */
export const compose = declaration("newsletter")(
  (user: { email: string | null }, edition: { title: string }): Draft => ({
    to: user.email ?? "",
    subject: edition.title,
  }),
);

/** The decorator form: labelled parameters, opened in the member. */
export class Mailer {
  @declaration("newsletter")
  async deliver(draft: Labelled<Draft, string>): StepResult<number, string> {
    const response = await fetch("https://mailer.example/send", {
      method: "POST",
      body: JSON.stringify(open(draft)),
    });
    return label(response.status);
  }
}
