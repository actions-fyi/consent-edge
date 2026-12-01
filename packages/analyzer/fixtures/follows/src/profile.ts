/** A class whose members are written through setters: the value is followed through them. */
import { table, text } from "@consentedge/sdk";

export const users = table("DB", "users", {
  subject: { column: "id", kind: "person" },
  columns: {
    id: text("account", "not null"),
    email: text("account"),
    day: text("newsletter"),
  },
});

/** What a profile can be told, as callers see it: the setters are behind this interface. */
export interface Editable {
  email: unknown;
  day: unknown;
}

export class Profile implements Editable {
  #email: unknown;
  #day: unknown;

  /** The setter keeps the value in a private field. */
  set email(value: unknown) {
    this.#email = value;
  }

  get email(): unknown {
    return this.#email;
  }

  /** A setter without a getter: the value is read through another member. */
  set day(value: unknown) {
    this.#day = value;
  }

  chosenDay(): unknown {
    return this.#day;
  }

  /** Writes what the setters kept. */
  async save(id: unknown): Promise<void> {
    await users.update({ id } as never, { email: this.#email, day: this.#day } as never);
  }
}
