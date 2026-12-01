/**
 * consentedge's own section: the text and the declaration it adds to every policy (protocol §4).
 */
import type { Declaration, Policy } from "./declaration.ts";
import { RESERVED_DECLARATION_ID } from "./identifiers.ts";

/**
 * The version of {@link CONSENTEDGE_SECTION}. It is the revision of the declaration, and a
 * policy version records which one it is served with. Raise it with any change to the texts or
 * to the declaration.
 */
export const CONSENTEDGE_SECTION_VERSION = 3;

/** The languages {@link CONSENTEDGE_SECTION} exists in. */
export const CONSENTEDGE_SECTION_LANGUAGES = ["en", "de"] as const;
/** One of {@link CONSENTEDGE_SECTION_LANGUAGES}. */
export type ConsentedgeSectionLanguage = (typeof CONSENTEDGE_SECTION_LANGUAGES)[number];

/**
 * The names of the middleware's own cookies, under both spellings (protocol §12, "Names"). They
 * are exact names, not prefixes: any other name is decided by the declarations. They are decided
 * before any declaration, and are the cookie patterns of consentedge's own declaration.
 */
export const OWN_COOKIE_PATTERNS = [
  "__Host-consentedge",
  "__Host-consentedge-identity",
  "__Host-consentedge-party",
  "consentedge",
  "consentedge-identity",
  "consentedge-party",
] as const;

/** The text of consentedge's own section, in Markdown, without variables. */
export const CONSENTEDGE_SECTION: Readonly<Record<ConsentedgeSectionLanguage, string>> = {
  en: [
    "## How your privacy choices are recorded",
    "",
    "This site uses consentedge to record your privacy choices and to apply them.",
    "",
    "- **Opaque IDs.** Your choices are kept under an ID this site gives you. consentedge does not receive your name or your email address. While you are not signed in, the ID is a random value in a cookie. The cookie is set when you make a choice, not before. The value is not derived from your device.",
    "- **Consent records.** Each choice is recorded with its time, the version of this policy, and the sections you allowed. A withdrawal is recorded in the same way. The records show what you chose and when. They contain no free text.",
    "- **Proof of consent.** When you make a choice on the consent page, the way you made it is recorded with it: the movements of your pointer or finger, scrolling and key presses on that page, each with its time since the page was shown; whether you reached the end of the policy; and which button you pressed, its text, its position and size, and the point where your click or touch landed. Which keys you pressed is not recorded. Nothing is sent if you leave the page without choosing. This record is kept as proof that the choice was made. Your IP address and the name of your browser are not recorded. The record is kept as long as the consent record and is erased with it.",
    "- **Signing in.** If you made choices before signing in, they are linked to your account when you sign in. Permissions you gave are carried over, and so is the fact that you answered a version of this policy: what you declined then stays declined, and you are not asked again for it. Not having chosen is never treated as a refusal. Where the choices on both sides do not fit together, you are asked.",
  ].join("\n"),
  de: [
    "## Wie Ihre Datenschutz-Entscheidungen festgehalten werden",
    "",
    "Diese Website verwendet consentedge, um Ihre Datenschutz-Entscheidungen festzuhalten und anzuwenden.",
    "",
    "- **Pseudonyme Kennungen.** Ihre Entscheidungen werden unter einer Kennung geführt, die diese Website Ihnen zuweist. consentedge erhält weder Ihren Namen noch Ihre E-Mail-Adresse. Solange Sie nicht angemeldet sind, ist die Kennung ein Zufallswert in einem Cookie. Das Cookie wird erst gesetzt, wenn Sie eine Entscheidung treffen. Der Wert wird nicht aus Ihrem Gerät abgeleitet.",
    "- **Einwilligungsnachweise.** Jede Entscheidung wird mit ihrem Zeitpunkt, der Version dieser Erklärung und den Abschnitten festgehalten, die Sie erlaubt haben. Ein Widerruf wird ebenso festgehalten. Die Nachweise zeigen, was Sie wann entschieden haben. Sie enthalten keinen Freitext.",
    "- **Nachweis der Einwilligung.** Wenn Sie auf der Einwilligungsseite eine Entscheidung treffen, wird mit ihr festgehalten, wie Sie sie getroffen haben: die Bewegungen Ihres Zeigers oder Fingers, das Scrollen und Tastendrücke auf dieser Seite, jeweils mit der Zeit seit dem Anzeigen der Seite; ob Sie das Ende der Erklärung erreicht haben; und welche Schaltfläche Sie gedrückt haben, ihr Text, ihre Position und Größe sowie der Punkt, an dem Ihr Klick oder Ihre Berührung auftraf. Welche Tasten Sie gedrückt haben, wird nicht festgehalten. Verlassen Sie die Seite ohne Entscheidung, wird nichts übermittelt. Diese Aufzeichnung dient als Nachweis, dass die Entscheidung getroffen wurde. Ihre IP-Adresse und der Name Ihres Browsers werden nicht festgehalten. Die Aufzeichnung wird so lange aufbewahrt wie der Einwilligungsnachweis und mit ihm gelöscht.",
    "- **Anmeldung.** Haben Sie vor der Anmeldung Entscheidungen getroffen, werden diese bei der Anmeldung mit Ihrem Konto verknüpft. Übernommen werden erteilte Einwilligungen und die Tatsache, dass Sie eine Version dieser Erklärung beantwortet haben: Was Sie dabei abgelehnt haben, bleibt abgelehnt, und Sie werden dazu nicht erneut gefragt. Keine Entscheidung getroffen zu haben, gilt nie als Ablehnung. Passen die Entscheidungen beider Seiten nicht zusammen, werden Sie gefragt.",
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
 * consentedge's own declaration for a locale (protocol §4): required, in the category
 * `necessary`, with the reserved ID `consentedge`, applying everywhere. It covers the opaque ID,
 * the consent records, the proof of consent, the identity link and the middleware's own cookies.
 */
export function consentedgeDeclaration(locale: string): Declaration {
  return {
    id: RESERVED_DECLARATION_ID,
    revision: CONSENTEDGE_SECTION_VERSION,
    optional: false,
    owner: "person",
    category: "necessary",
    jurisdiction: [],
    dependsOn: [],
    data: {
      "consent.identity_link": ["store", "use"],
      "consent.interaction_trace": ["collect", "store", "use"],
      "consent.party_id": ["collect", "store", "use"],
      "consent.records": ["collect", "store", "use"],
    },
    recipients: [],
    hosts: [],
    scripts: [],
    cookies: [...OWN_COOKIE_PATTERNS],
    storage: [],
    zones: [],
    deletion: [],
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
