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

[ARCHITECTURE.md](ARCHITECTURE.md#trust-and-keys) has the details. In short:

- **Three parties sign, each with its own key.** Core, the middleware in front of a site, and
  the app each hold one Ed25519 private key and publish the public half. There are no shared
  secrets. Tokens live at most five minutes; identity tokens and request signatures are
  accepted once.
- **Trust boundaries.**
  - Core trusts an app's server for the app's own parties and for nothing else. An app asserts
    who a user is and what authority they hold; core checks the token, not memberships.
  - Core trusts the middleware of a site to have shown the consent page. An app cannot record
    consent. Core verifies the middleware's receipt and that the proof of consent fits the
    record.
  - The middleware trusts the app for who is signed in, and for nothing else. It checks every
    response: the declarations the app says it processed, each cookie, each script tag, and the
    hosts a page may reach.
  - Nothing connects a repository or CI to core. They hold no credential.
  - Administrators are whoever the configured identity provider lets in. One of them, the
    privacy contact, approves policy versions. Only approved content is served to visitors.
- **Records hold no IP address, user agent or free text.** The event schema rejects unknown
  members. Logs carry event names and codes, never a URL, header, cookie, token or ID.
- **The proof of consent is the interaction on the consent page:** pointer, touch, scroll and
  the class of each key press, with the pressed button and where the press landed. Nothing is
  sent before a button is pressed. It is stored beside the consent record and deleted when an
  erasure of everything is completed.
- **The visitor ID is random.** It is in a first-party, `HttpOnly` cookie that is set only when
  the visitor makes a choice. It is not derived from an IP address, a user agent or a
  fingerprint.
- **The record log is tamper-evident,** not tamper-proof: a hash chain, with a signed
  checkpoint of its head kept outside the database.
- **The dashboards** load nothing from other origins, set no cookie and use no browser storage.

In scope: anything that lets one party read or change another's records, record a consent that
was not given on a consent page or in the privacy portal, bypass approval of a policy version,
be treated as entitled without consent, get a cookie, script or host past the middleware that
no consented declaration lists, forge or replay a credential, or put personal data where the
design says none goes.

Known weaknesses are listed under "Known limitations" in
[ARCHITECTURE.md](ARCHITECTURE.md#known-limitations). Two to know before reporting:

- Whoever holds a site's middleware key can make consent records for that site. Core checks
  that a proof is consistent, not that a person produced it. The middleware takes a choice only
  with the single-use token of a consent page it served; a script that runs on the site's origin
  can still open that page and read the token.
- A site starts with its Content-Security-Policy in report-only mode. In that mode a script
  added at run time is reported, not blocked.

A report about a known weakness is still welcome if it shows a worse consequence than the one
described.
