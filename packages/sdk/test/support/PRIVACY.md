<!-- consentedge:policy
app: example
locale: en
-->

# Privacy policy

Example Ltd runs this site. Questions go to {{contact.name}}.

<!-- consentedge:declaration
id: account
optional: false
owner: person
data: account.email = collect, store, use
data: account.locale = collect, store, use
retention: P2Y
cookies: session
-->

## Your account

We keep your email address to sign you in.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: catalogue
optional: false
owner: public
data: newsletter.edition = store, use
hosts: editions.example
-->

## Our catalogue

We publish editions of our newsletter.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: newsletter
optional: true
owner: person
category: marketing
depends-on: account, catalogue
data: newsletter.draft = store, use, share
recipients: example-mailer
hosts: mailer.example
retention: P90D
-->

## Newsletter

We send you our newsletter.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: performance-tracking
optional: true
owner: person
category: measurement
jurisdiction: EU, US-CA
depends-on: account
data: usage.page_views = collect, use
hosts: *.analytics.example
retention: P30D
cookies: _perf_*
-->

## Performance measurement

We measure which pages are used.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: reading-habits
optional: true
owner: person
category: experience
jurisdiction: EU, US-CA
depends-on: performance-tracking
data: usage.habits = store, use
-->

## Reading habits

We work out from the page statistics what you read most, to order the newsletter for you.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: team-directory
optional: true
owner: organisation
category: functionality
data: team.members = store, use
-->

## Team directory

We list the members of your organisation to each other.

<!-- /consentedge:declaration -->
