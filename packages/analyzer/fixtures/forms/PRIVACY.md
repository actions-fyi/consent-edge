<!-- consentedge:policy
app: forms
locale: en
-->

# Privacy policy

<!-- consentedge:declaration
id: account
optional: false
owner: person
data: account.name = collect, use
-->

## Your account

We use your name to address you.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: newsletter
optional: true
owner: person
category: functionality
depends-on: account
data: newsletter.text = use, share
hosts: mail.example
-->

## Newsletter

We send you the newsletter.

<!-- /consentedge:declaration -->
