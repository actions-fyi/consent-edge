/**
 * The built-in evidence export for the Standard-Datenschutzmodell (the first audit
 * framework to map to). It lists the model's seven protection goals with the mechanisms of
 * consentedge that serve each and what this deployment shows for them right now. It is a mapping,
 * not an assessment: consentedge is not an ISMS.
 */
import { definePlugin, PLUGIN_API_VERSION } from "@consentedge/plugin-api";
import type { DeploymentFacts, EvidenceItem } from "@consentedge/plugin-api";
import * as v from "valibot";

type Evidence = EvidenceItem["evidence"];

const GOALS: readonly {
  id: string;
  title: string;
  mechanisms: string[];
  evidence(facts: DeploymentFacts): Evidence;
}[] = [
  {
    id: "datenminimierung",
    title: "Datenminimierung",
    mechanisms: [
      "Records hold pseudonymous subject references only: no IP addresses, no user agents, no free text",
      "Every data path of an app is labelled with a declaration of its policy",
    ],
    evidence: () => [],
  },
  {
    id: "verfuegbarkeit",
    title: "Verfügbarkeit",
    mechanisms: [
      "Apps decide entitlements from local state and do not depend on core being reachable",
      "A subject's records can be exported",
      "Old stretches of the log are copied to the archive bucket",
      "A record that cannot be delivered is kept and retried until it is taken; none is lost in a dead-letter queue",
    ],
    evidence: (facts) => [
      { label: "Archive segments", value: facts.archive.segments },
      { label: "Records core holds for retry", value: facts.waiting.core },
      { label: "Records middlewares and apps hold for retry", value: facts.waiting.reported },
    ],
  },
  {
    id: "integritaet",
    title: "Integrität",
    mechanisms: [
      "Events are content-addressed: an event's ID is the hash of its content",
      "Core's log is hash-chained; the archive index anchors its older part",
    ],
    evidence: (facts) => [
      { label: "Log chain verifies", value: facts.log.ok },
      { label: "Log entries checked", value: facts.log.checked },
      { label: "Whole log checked", value: facts.log.complete },
      { label: "Archive matches the log", value: facts.archive.ok },
    ],
  },
  {
    id: "vertraulichkeit",
    title: "Vertraulichkeit",
    mechanisms: [
      "Store access is confined to one layer of core",
      "Authority scopes on every recorded action",
      "Admin access behind Cloudflare Access or OIDC; no shared secrets",
    ],
    evidence: (facts) => [
      { label: "Admin sign-in configured", value: facts.adminSignInConfigured },
    ],
  },
  {
    id: "nichtverkettung",
    title: "Nichtverkettung",
    mechanisms: [
      "Consent and its text are per declaration",
      "Subjects are scoped per app; device subjects are kept per app",
    ],
    evidence: (facts) => [{ label: "Apps", value: facts.apps }],
  },
  {
    id: "transparenz",
    title: "Transparenz",
    mechanisms: [
      "Every policy content an app served is kept as a version; the privacy contact approves each before it is in force",
      "The record of processing activities is generated from the declarations",
      "The user dashboard shows choices, versions and their text",
    ],
    evidence: (facts) => [
      { label: "Privacy contact named", value: facts.privacyContactNamed },
      { label: "Apps with a policy in force", value: facts.policiesInForce },
      { label: "Policy versions awaiting approval", value: facts.pendingPolicyVersions },
    ],
  },
  {
    id: "intervenierbarkeit",
    title: "Intervenierbarkeit",
    mechanisms: [
      "Withdrawal wherever granting is possible, effective at once",
      "Export and erasure requests are brokered to the app and tracked with a one-month deadline",
      "Deletion the app cannot do itself is a task for the privacy contact; an erasure completes only when its tasks are done",
    ],
    evidence: (facts) => [
      { label: "Open requests", value: facts.requests.open },
      { label: "Overdue requests", value: facts.requests.overdue },
      { label: "Open deletion tasks", value: facts.deletionTasks.open },
    ],
  },
];

/** Evidence export for the Standard-Datenschutzmodell, version 3.1. */
export const sdmEvidenceExport = definePlugin({
  apiVersion: PLUGIN_API_VERSION,
  kind: "evidence-export",
  id: "sdm",
  title: "Standard-Datenschutzmodell",
  framework: "sdm-3.1",
  configSchema: v.strictObject({}),
  async export(source, context) {
    const facts = await source.facts();
    return {
      framework: "sdm-3.1",
      title: "Standard-Datenschutzmodell 3.1: Gewährleistungsziele",
      generatedAt: new Date(context.now()).toISOString(),
      items: GOALS.map((goal) => ({
        id: goal.id,
        title: goal.title,
        mechanisms: goal.mechanisms,
        evidence: goal.evidence(facts),
      })),
    };
  },
});
