/** What the tests of the dashboards share. */

/** A site's policy as a `PRIVACY.md`: one required and two optional declarations. */
export const POLICY = `<!-- consentedge:policy
app: shop
locale: en
-->

# Privacy policy

{{controller.name}} runs this shop.

<!-- consentedge:declaration
id: account
revision: 1
optional: false
owner: person
category: necessary
data: contact.email = collect, store, use
retention: P3Y
cookies: session
-->

## Your account

We keep your email address to sign you in.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: newsletter
revision: 1
optional: true
owner: person
category: functionality
data: contact.email = share, use
recipients: mailer.example
-->

## Newsletter

Once a month we send you news.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: analytics
revision: 2
optional: true
owner: person
category: measurement
depends-on: account
hosts: *.analytics.example
cookies: _stats_*
-->

## Analytics

We count page views.

<!-- /consentedge:declaration -->
`;
