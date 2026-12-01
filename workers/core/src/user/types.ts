/**
 * What the user API answers, as plain data: the shapes the privacy portal reads. Nothing here
 * touches a binding.
 */
import type {
  CategoryView,
  ConsentState,
  DeletionGuidance,
  DeclarationView,
  Jurisdiction,
  PolicyVersionState,
  PolicyView,
  Tier,
} from "@consentedge/schema";

import type { RequestView } from "../requests/types.ts";

export type { RequestView };

/**
 * A request as the privacy portal shows it. For an erasure it carries what is left for the user
 * to do themselves (protocol §12, "Deletion guidance"); empty otherwise.
 */
export interface PortalRequestView extends RequestView {
  guidance: DeletionGuidance[];
}

/** What `POST /user/api/withdrawals` answers. */
export interface WithdrawalView {
  /** The ID of the `withdrawn` record. */
  id: string;
  state: ConsentState;
  /** What is left for the user to do themselves for the declarations withdrawn. */
  guidance: DeletionGuidance[];
}

/** What `POST /user/api/session` and `GET /user/api/session` answer. */
export interface SessionView {
  app: string;
  /** The person acting, and the party the session is for. */
  actor: string;
  subject: string;
  authority: string[];
  expiresAt: string;
  /** The session token; only when the session is opened. */
  token?: string;
}

/** One declaration as the portal lists it. */
export interface ChoiceDeclaration extends DeclarationView {
  /**
   * False for required declarations and for declarations the party's kind cannot consent to.
   * Whether the session may change anything at all is `ChoicesView.mayConsent`.
   */
  canChoose: boolean;
}

/** What `GET /user/api/choices` answers. */
export interface ChoicesView {
  app: string;
  /** The party the choices are for, and the person acting. */
  subject: string;
  actor: string;
  /** Whether the session may grant and withdraw for the party. */
  mayConsent: boolean;
  jurisdiction: Jurisdiction;
  /** Whether the request carried the Global Privacy Control signal. */
  gpc: boolean;
  /** The version in force; null when none is. */
  policy: { number: number; locale: string; effectiveAt: string | null } | null;
  state: ConsentState;
  /**
   * The declarations that apply in the jurisdiction, grouped by category, each with the Markdown
   * of its block, the party's `choice` and `gpcRefused`. A declaration the signal refuses can
   * still be granted here.
   */
  categories: (Omit<CategoryView, "declarations"> & { declarations: ChoiceDeclaration[] })[];
  /** The variables the version lacks a value for, if it cannot be rendered. Normally empty. */
  missing: string[];
}

/** What `GET /user/api/versions` answers. */
export interface VersionsView {
  /** The version the party answered last, and when; null if it never did. */
  answered: ConsentState["answered"];
  /** The versions that are or were in force, newest first. */
  versions: {
    number: number;
    state: PolicyVersionState;
    locale: string;
    tier: Tier;
    effectiveAt: string | null;
    inForceAt: string | null;
    supersededAt: string | null;
  }[];
}

/** What `GET /user/api/versions/:number` answers: the version as served to this visitor. */
export interface VersionView {
  number: number;
  state: PolicyVersionState;
  effectiveAt: string | null;
  /** The policy as Markdown. Treat it as untrusted when turning it into HTML. */
  markdown: string;
  view: PolicyView;
}
