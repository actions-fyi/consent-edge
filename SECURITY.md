# Security policy

## Reporting a vulnerability

Report vulnerabilities through GitHub's private vulnerability reporting for this repository:
open the repository's **Security** tab and choose **Report a vulnerability**. The report is
visible to the maintainers only.

Do not open a public issue, pull request or discussion for a vulnerability.

Please include:

- which package or component is affected, and at which commit;
- what an attacker can do, and what they need for it (a registered app, a signed-in user,
  network position);
- steps or a test that reproduce it.

Do not include real personal data in a report.

## Supported versions

None. consentedge is pre-release: there is no version before 1.0 that receives security fixes,
and nothing is published. Fixes go to the main branch.

## Security model in brief

[ARCHITECTURE.md](ARCHITECTURE.md#security) has the details. In short:

- **Trust boundaries.** Core trusts an app for the app's own subjects and purposes and for
  nothing else. An app asserts who a user is and what authority they hold; core checks the
  token, not memberships. CI is trusted per app by repository, ref and optionally environment.
  Administrators are whoever the configured identity provider lets in; one of them, the privacy
  contact, approves policy versions.
- **Authentication is asymmetric.** There are no shared secrets. Every party signs with
  Ed25519 and publishes its keys; tokens live at most five minutes; identity tokens and
  request signatures are accepted once.
- **Records hold no IP address, user agent or free text.** The event schema rejects unknown
  members.
- **The record log is tamper-evident,** not tamper-proof: a hash chain, with a signed
  checkpoint of its head kept outside the database.
- **The dashboards** load nothing from other origins, set no cookie and use no browser storage.

In scope: anything that lets one party read or change another's records, record an event it
may not record, bypass approval of a policy version, obtain an entitlement without its
condition, forge or replay a credential, or put personal data where the design says none goes.

Known weaknesses are listed under "Known limitations" in
[ARCHITECTURE.md](ARCHITECTURE.md#known-limitations). A report about one of them is still
welcome if it shows a worse consequence than the one described.
