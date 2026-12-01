/**
 * The words of the middleware's own pages, in English and German. The button texts, the choice
 * labels, the category labels and the warning come from the schema package; these are the rest.
 * The language is the policy's: localisation, not translation.
 */
import type { ConsentedgeSectionLanguage } from "@consentedge/schema";

/** The texts of one language. */
export interface Texts {
  consentTitle: string;
  consentIntro: string;
  consentReask: string;
  policyTitle: string;
  required: string;
  optional: string;
  allow: (title: string) => string;
  needs: (titles: string) => string;
  notAvailable: string;
  buttonsLabel: string;
  buttonsHint: string;
  noScript: string;
  failed: string;
  changed: string;
  yourChoices: string;
  yourChoicesIntro: string;
  noChoices: string;
  withdraw: string;
  change: string;
  /** The control that switches on a declaration Global Privacy Control refuses. */
  switchOn: string;
  /** The control that switches on a declaration the party declined or withdrew. */
  allowNow: string;
  /** The panel shown after a withdrawal or erasure: what the user has to do themselves. */
  guidanceTitle: string;
  guidanceIntro: string;
  guidanceLink: string;
  portal: string;
  policyLink: string;
  linksLabel: string;
  erase: string;
  eraseHint: string;
  eraseConfirm: string;
  erased: string;
  mergeTitle: string;
  mergeIntro: string;
  mergeOnDevice: string;
  mergeInAccount: string;
  mergeReasonWithdrawal: string;
  mergeReasonVersions: string;
  noPolicyTitle: string;
  noPolicy: string;
  back: string;
  version: (number: number) => string;
  skip: string;
}

/** The texts, by language. */
export const TEXTS: Readonly<Record<ConsentedgeSectionLanguage, Texts>> = {
  en: {
    consentTitle: "Your privacy choices",
    consentIntro:
      "Please read how this site handles data. Some uses are optional: they stay off unless you allow them. The buttons are at the end of the policy.",
    consentReask: "You can change your choices at any time on the privacy policy page.",
    policyTitle: "Privacy policy",
    required: "Required",
    optional: "Optional",
    allow: (title) => `Allow: ${title}`,
    needs: (titles) => `Needs: ${titles}`,
    notAvailable: "You cannot change this here.",
    buttonsLabel: "Your choice",
    buttonsHint:
      "“Allow all” allows every optional use above. “Only required” allows none. “Allow selected” allows the boxes you ticked.",
    noScript:
      "This page needs JavaScript to record your choice. Until you choose, only what is required is used.",
    failed: "Your choice could not be saved. Please try again.",
    changed: "The policy has changed since this page was loaded. It is shown again.",
    yourChoices: "Your choices",
    yourChoicesIntro: "What you have allowed on this site. A withdrawal takes effect at once.",
    noChoices: "You have not been asked for anything optional on this site.",
    withdraw: "Withdraw",
    change: "Change your choices",
    switchOn: "Allow in spite of the signal",
    allowNow: "Allow",
    guidanceTitle: "What is left for you to do",
    guidanceIntro:
      "This site cannot delete the following for you. Please take these steps yourself.",
    guidanceLink: "Open",
    portal: "Privacy portal",
    policyLink: "Privacy policy",
    linksLabel: "Privacy",
    erase: "Request erasure",
    eraseHint:
      "Asks the site to erase what it holds about you, and removes all cookies and stored data of this site from this browser.",
    eraseConfirm: "Erase everything",
    erased: "Your request was recorded. The cookies and stored data of this site were removed.",
    mergeTitle: "Confirm your choices",
    mergeIntro:
      "You made privacy choices on this device before signing in, and your account holds different ones. Please say what applies from now on. Unticked boxes are not allowed.",
    mergeOnDevice: "On this device",
    mergeInAccount: "In your account",
    mergeReasonWithdrawal: "One of the two was a withdrawal.",
    mergeReasonVersions: "The two answers were given for different versions of the policy.",
    noPolicyTitle: "Privacy policy not available",
    noPolicy: "This site has no approved privacy policy yet. Nothing optional is in use.",
    back: "Back to the site",
    version: (number) => `Version ${number}`,
    skip: "Skip to the buttons",
  },
  de: {
    consentTitle: "Ihre Datenschutz-Auswahl",
    consentIntro:
      "Bitte lesen Sie, wie diese Website mit Daten umgeht. Manche Verwendungen sind optional: Sie bleiben aus, solange Sie sie nicht erlauben. Die Schaltflächen stehen am Ende der Erklärung.",
    consentReask:
      "Sie können Ihre Auswahl jederzeit auf der Seite der Datenschutzerklärung ändern.",
    policyTitle: "Datenschutzerklärung",
    required: "Erforderlich",
    optional: "Optional",
    allow: (title) => `Erlauben: ${title}`,
    needs: (titles) => `Benötigt: ${titles}`,
    notAvailable: "Das können Sie hier nicht ändern.",
    buttonsLabel: "Ihre Auswahl",
    buttonsHint:
      "„Alle erlauben“ erlaubt jede optionale Verwendung oben. „Nur erforderliche“ erlaubt keine. „Auswahl erlauben“ erlaubt die angekreuzten Felder.",
    noScript:
      "Diese Seite benötigt JavaScript, um Ihre Auswahl festzuhalten. Bis Sie wählen, wird nur Erforderliches verwendet.",
    failed: "Ihre Auswahl konnte nicht gespeichert werden. Bitte versuchen Sie es erneut.",
    changed:
      "Die Erklärung hat sich geändert, seit diese Seite geladen wurde. Sie wird neu angezeigt.",
    yourChoices: "Ihre Auswahl",
    yourChoicesIntro: "Was Sie auf dieser Website erlaubt haben. Ein Widerruf gilt sofort.",
    noChoices: "Sie wurden auf dieser Website nach nichts Optionalem gefragt.",
    withdraw: "Widerrufen",
    change: "Auswahl ändern",
    switchOn: "Trotz des Signals erlauben",
    allowNow: "Erlauben",
    guidanceTitle: "Was Sie selbst noch tun müssen",
    guidanceIntro:
      "Das Folgende kann diese Website nicht für Sie löschen. Bitte erledigen Sie diese Schritte selbst.",
    guidanceLink: "Öffnen",
    portal: "Datenschutz-Portal",
    policyLink: "Datenschutzerklärung",
    linksLabel: "Datenschutz",
    erase: "Löschung verlangen",
    eraseHint:
      "Fordert die Website auf, zu löschen, was sie über Sie gespeichert hat, und entfernt alle Cookies und gespeicherten Daten dieser Website aus diesem Browser.",
    eraseConfirm: "Alles löschen",
    erased:
      "Ihr Antrag wurde festgehalten. Die Cookies und gespeicherten Daten dieser Website wurden entfernt.",
    mergeTitle: "Bestätigen Sie Ihre Auswahl",
    mergeIntro:
      "Sie haben auf diesem Gerät vor der Anmeldung eine Datenschutz-Auswahl getroffen, und in Ihrem Konto steht eine andere. Bitte sagen Sie, was ab jetzt gilt. Nicht angekreuzte Felder sind nicht erlaubt.",
    mergeOnDevice: "Auf diesem Gerät",
    mergeInAccount: "In Ihrem Konto",
    mergeReasonWithdrawal: "Eine der beiden Angaben war ein Widerruf.",
    mergeReasonVersions: "Die beiden Angaben gelten für verschiedene Fassungen der Erklärung.",
    noPolicyTitle: "Datenschutzerklärung nicht verfügbar",
    noPolicy:
      "Diese Website hat noch keine freigegebene Datenschutzerklärung. Es wird nichts Optionales verwendet.",
    back: "Zurück zur Website",
    version: (number) => `Fassung ${number}`,
    skip: "Zu den Schaltflächen springen",
  },
};
