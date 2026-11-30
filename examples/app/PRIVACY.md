<!-- consentedge:policy
app: example
locale: en
category: insights = measurement "Insights"
-->

# Privacy policy

{{controller.name}} runs the example shop. Questions about this policy go to {{controller.email}}.

{{#if jurisdiction EU, GB}}
You can complain to the data protection authority of the country you live in.
{{else}}
You can complain to the consumer protection authority of the place you live in.
{{/if}}

<!-- consentedge:declaration
id: account
revision: 1
optional: false
owner: person
data: account.customer_number = collect, store, use
data: account.organisation = collect, store, use
retention: P2Y
cookies: session
-->

## Your account

When you sign in, we keep your customer number and the organisation you act for. The cookie
`session` keeps you signed in.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: preferences
revision: 1
optional: true
owner: person
category: functionality
data: preferences.theme = collect, use
cookies: theme
storage: prefs.*
-->

## Display preferences

We remember whether you chose the light or the dark theme, in the cookie `theme` and in your
browser's storage.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: analytics
revision: 1
optional: true
owner: person
category: insights
data: usage.page_views = collect, store, use
hosts: stats.example.net
scripts: /assets/stats.js
retention: P90D
cookies: _stats_*
storage: stats.*
-->

## Page statistics

We count which pages of the shop are opened. The cookie `_stats_id` tells one browser from
another. Counts of signed-in customers are kept for 90 days.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: recommendations
revision: 1
optional: true
owner: person
category: marketing
depends-on: analytics
data: usage.page_views = use
-->

## Suggestions

We suggest products that fit the pages you opened. This needs the page statistics.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: loyalty
revision: 1
optional: true
owner: person
category: experience
jurisdiction: EU, GB
depends-on: account
data: loyalty.member_since = collect, store, use
-->

## Loyalty programme

We keep the day you joined the loyalty programme. The programme is offered in the European Union
and in the United Kingdom.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: team
revision: 1
optional: true
owner: organisation
category: functionality
data: team.wishlist = collect, store, use
-->

## Team wish list

Members of an organisation share one wish list. An authorised representative decides this for
the organisation.

<!-- /consentedge:declaration -->
