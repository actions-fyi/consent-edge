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
deletion: host mailer.example = manual "Remove the contact from the mailing list by its reference."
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
deletion: host *.analytics.example = user "Sign in and delete your profile." https://privacy.analytics.example/delete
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

<!-- consentedge:declaration
id: members-area
optional: false
owner: person
depends-on: account
data: members.visits = collect, use
zones: /members/*
-->

## Members' area

In the members' area we note your visits to keep it safe. This applies there only.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: members-chat
optional: true
owner: person
category: functionality
depends-on: members-area
data: members.messages = store, use
zones: /members/chat/*
-->

## Members' chat

In the chat of the members' area we keep your messages.

<!-- /consentedge:declaration -->
