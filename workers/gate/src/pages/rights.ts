/**
 * The rights section the middleware adds to a served policy (protocol §4, "Rights section"):
 * which rights people have where the visitor is, and where to exercise them. The texts are
 * general statements, not legal advice for a particular site; a deployment that needs other
 * words writes them into its policy with `{{#if jurisdiction …}}`.
 */
import {
  consentedgeSectionLanguage,
  EEA_COUNTRIES,
  type Jurisdiction,
  type RightsSection,
} from "@consentedge/schema";

const EUROPE = {
  en: (portal: string) =>
    [
      "## Your rights",
      "",
      "Under the General Data Protection Regulation you have the right to access the data held about you, to have it corrected or erased, to restrict or object to its processing, and to receive it in a portable form. You can withdraw a consent at any time; the withdrawal does not affect what was done before it. You can also complain to a data protection supervisory authority.",
      "",
      `You can see and change your choices, withdraw them and make requests in the [privacy portal](${portal}).`,
    ].join("\n"),
  de: (portal: string) =>
    [
      "## Ihre Rechte",
      "",
      "Nach der Datenschutz-Grundverordnung haben Sie das Recht auf Auskunft über die zu Ihnen gespeicherten Daten, auf Berichtigung und Löschung, auf Einschränkung der Verarbeitung und Widerspruch dagegen sowie auf Datenübertragbarkeit. Eine Einwilligung können Sie jederzeit widerrufen; der Widerruf berührt nicht, was bis dahin geschehen ist. Sie können sich außerdem bei einer Datenschutz-Aufsichtsbehörde beschweren.",
      "",
      `Im [Datenschutz-Portal](${portal}) können Sie Ihre Auswahl einsehen, ändern und widerrufen und Anträge stellen.`,
    ].join("\n"),
};

const UNITED_KINGDOM = {
  en: (portal: string) =>
    [
      "## Your rights",
      "",
      "Under UK data protection law you have the right to access the data held about you, to have it corrected or erased, to restrict or object to its processing, and to receive it in a portable form. You can withdraw a consent at any time. You can also complain to the Information Commissioner's Office.",
      "",
      `You can see and change your choices, withdraw them and make requests in the [privacy portal](${portal}).`,
    ].join("\n"),
  de: (portal: string) =>
    [
      "## Ihre Rechte",
      "",
      "Nach britischem Datenschutzrecht haben Sie das Recht auf Auskunft über die zu Ihnen gespeicherten Daten, auf Berichtigung und Löschung, auf Einschränkung der Verarbeitung und Widerspruch dagegen sowie auf Datenübertragbarkeit. Eine Einwilligung können Sie jederzeit widerrufen. Sie können sich außerdem beim Information Commissioner's Office beschweren.",
      "",
      `Im [Datenschutz-Portal](${portal}) können Sie Ihre Auswahl einsehen, ändern und widerrufen und Anträge stellen.`,
    ].join("\n"),
};

const CALIFORNIA = {
  en: (portal: string) =>
    [
      "## Your rights in California",
      "",
      "Under the California Consumer Privacy Act you have the right to know what personal information is collected about you, to have it deleted or corrected, and to opt out of its sale or sharing. You will not be treated differently for exercising these rights. A Global Privacy Control signal from your browser is honoured as an opt-out.",
      "",
      `You can see and change your choices and make requests in the [privacy portal](${portal}).`,
    ].join("\n"),
  de: (portal: string) =>
    [
      "## Ihre Rechte in Kalifornien",
      "",
      "Nach dem California Consumer Privacy Act haben Sie das Recht zu erfahren, welche personenbezogenen Informationen über Sie erhoben werden, sie löschen oder berichtigen zu lassen und ihrem Verkauf oder ihrer Weitergabe zu widersprechen. Sie werden nicht anders behandelt, weil Sie diese Rechte ausüben. Ein Global-Privacy-Control-Signal Ihres Browsers gilt als Widerspruch.",
      "",
      `Im [Datenschutz-Portal](${portal}) können Sie Ihre Auswahl einsehen und ändern und Anträge stellen.`,
    ].join("\n"),
};

function textsFor(jurisdiction: Jurisdiction): typeof EUROPE | null {
  // An unknown location is treated as the European Union (protocol §8).
  if (
    jurisdiction.country === null ||
    (EEA_COUNTRIES as readonly string[]).includes(jurisdiction.country)
  )
    return EUROPE;
  if (jurisdiction.country === "GB") return UNITED_KINGDOM;
  if (jurisdiction.region === "US-CA") return CALIFORNIA;
  return null;
}

/** The rights section for a site whose privacy portal is at `portalUrl`. */
export function rightsSection(portalUrl: string): RightsSection {
  return (jurisdiction, locale) =>
    textsFor(jurisdiction)?.[consentedgeSectionLanguage(locale)](portalUrl) ?? null;
}
