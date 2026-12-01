<!-- consentedge:policy
app: fixture
locale: en
category: performance = measurement "Performance"
-->

# Privacy policy

Fixture Ltd runs this site. Questions go to {{contact.name}} at {{contact.email}}.

<!-- consentedge:declaration
id: account
revision: 1
optional: false
owner: person
data: account.email = collect, store, use
retention: P2Y
cookies: session
-->

## Your account

We keep your email address to sign you in.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: catalogue
revision: 1
optional: false
owner: public
data: catalogue.editions = store, use
-->

## Our editions

The editions of the newsletter are public.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: newsletter
revision: 1
optional: true
owner: person
category: functionality
depends-on: account, catalogue
data: newsletter.day = collect, store, use
recipients: example-mailer
hosts: mailer.example
retention: P1Y
deletion: host mailer.example = manual "Remove the address from the mailing list at the mailer."
-->

## Newsletter

We send you the newsletter on the day you choose.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: performance-tracking
revision: 1
optional: true
owner: person
category: performance
data: usage.page_views = collect, store, use
retention: P90D
cookies: _perf_*
zones: /
-->

## Performance measurement

We measure which pages are used.

<!-- /consentedge:declaration -->
