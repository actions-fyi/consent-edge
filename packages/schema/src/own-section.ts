/**
 * consentedge's own section: the text and the declaration it adds to every policy (protocol §4).
 */
import type { Declaration, Policy } from "./declaration.ts";
import { OWN_COOKIE_PATTERNS } from "./gate.ts";
import { RESERVED_DECLARATION_ID } from "./identifiers.ts";

/**
 * The version of {@link CONSENTEDGE_SECTION}. It is the revision of the declaration, and a
 * policy version records which one it is served with. Raise it with any change to the texts or
 * to the declaration.
 */
export const CONSENTEDGE_SECTION_VERSION = 1;

/** The languages {@link CONSENTEDGE_SECTION} exists in. */
export const CONSENTEDGE_SECTION_LANGUAGES = ["en", "de"] as const;
/** One of {@link CONSENTEDGE_SECTION_LANGUAGES}. */
export type ConsentedgeSectionLanguage = (typeof CONSENTEDGE_SECTION_LANGUAGES)[number];

/** The text of consentedge's own section, in Markdown, without variables. */
export const CONSENTEDGE_SECTION: Readonly<Record<ConsentedgeSectionLanguage, string>> = {
  en: [
    "## How your privacy choices are recorded",
    "",
    "This site uses consentedge to record your privacy choices and to apply them.",
    "",
    "- **Opaque IDs.** Your choices are kept under an ID this site gives you. consentedge does not receive your name or your email address. It does not record your IP address or which browser you use. While you are not signed in, the ID is a random value in a cookie. The cookie is set when you make a choice, not before. The value is not derived from your device.",
    "- **Consent records.** Each choice is recorded with its time, the version of this policy, and the sections you agreed to or refused. A withdrawal is recorded in the same way. The records show what you chose and when. They contain no free text.",
    "- **Signing in.** If you made choices before signing in, they are linked to your account when you sign in. Only permissions you gave are carried over. Not having chosen is never treated as a refusal. Where the choices on both sides do not fit together, you are asked.",
  ].join("\n"),
  de: [
    "## Wie Ihre Datenschutz-Entscheidungen festgehalten werden",
    "",
    "Diese Website verwendet consentedge, um Ihre Datenschutz-Entscheidungen festzuhalten und anzuwenden.",
    "",
    "- **Pseudonyme Kennungen.** Ihre Entscheidungen werden unter einer Kennung geführt, die diese Website Ihnen zuweist. consentedge erhält weder Ihren Namen noch Ihre E-Mail-Adresse. Es speichert weder Ihre IP-Adresse noch, welchen Browser Sie verwenden. Solange Sie nicht angemeldet sind, ist die Kennung ein Zufallswert in einem Cookie. Das Cookie wird erst gesetzt, wenn Sie eine Entscheidung treffen. Der Wert wird nicht aus Ihrem Gerät abgeleitet.",
    "- **Einwilligungsnachweise.** Jede Entscheidung wird mit ihrem Zeitpunkt, der Version dieser Erklärung und den Abschnitten festgehalten, denen Sie zugestimmt oder die Sie abgelehnt haben. Ein Widerruf wird ebenso festgehalten. Die Nachweise zeigen, was Sie wann entschieden haben. Sie enthalten keinen Freitext.",
    "- **Anmeldung.** Haben Sie vor der Anmeldung Entscheidungen getroffen, werden diese bei der Anmeldung mit Ihrem Konto verknüpft. Übernommen werden nur erteilte Einwilligungen. Keine Entscheidung getroffen zu haben, gilt nie als Ablehnung. Passen die Entscheidungen beider Seiten nicht zusammen, werden Sie gefragt.",
  ].join("\n"),
};

/**
 * The language of {@link CONSENTEDGE_SECTION} for a locale: German for `de` and `de-…`, English
 * for every other locale.
 */
export function consentedgeSectionLanguage(locale: string): ConsentedgeSectionLanguage {
  return locale === "de" || locale.startsWith("de-") ? "de" : "en";
}

/**
 * consentedge's own declaration for a locale (protocol §4): required, with the reserved ID
 * `consentedge`, covering the opaque ID, the consent records, the identity link and the
 * middleware's own cookies.
 */
export function consentedgeDeclaration(locale: string): Declaration {
  return {
    id: RESERVED_DECLARATION_ID,
    revision: CONSENTEDGE_SECTION_VERSION,
    optional: false,
    owner: "person",
    dependsOn: [],
    data: {
      "consent.identity_link": ["store", "use"],
      "consent.party_id": ["collect", "store", "use"],
      "consent.records": ["collect", "store", "use"],
    },
    recipients: [],
    hosts: [],
    cookies: [...OWN_COOKIE_PATTERNS],
    storage: [],
    text: CONSENTEDGE_SECTION[consentedgeSectionLanguage(locale)],
  };
}

/**
 * Returns the policy with consentedge's own section appended as its last part (protocol §4).
 * The policy hashed and versioned is the one without it; this is the one that is rendered.
 * Throws a `TypeError` if the policy already has a declaration with the reserved ID.
 */
export function withConsentedgeSection(policy: Policy): Policy {
  if (policy.declarations.some((declaration) => declaration.id === RESERVED_DECLARATION_ID)) {
    throw new TypeError(`The policy already declares ${RESERVED_DECLARATION_ID}`);
  }
  return {
    ...policy,
    body: [...policy.body, { declaration: RESERVED_DECLARATION_ID }],
    declarations: [...policy.declarations, consentedgeDeclaration(policy.locale)],
  };
}
