# What the site sends Google Analytics (W106)

The property's measurement ID is in the code (`GA_MEASUREMENT_ID`, `lib/site.ts`; public). `next.config.ts` writes it into every
production build as `NEXT_PUBLIC_GA_ID`, over any set where it is built; `next dev` has one only if `.env.local` does, and without
one nothing here does anything. The code is
`lib/analytics/` (`events.ts` is the whole list: an event or a parameter that isn't in it can't be sent) and
`components/analytics/`. Only `lib/analytics/ga.ts` speaks to Google; everything else calls `track`.

## The visitor's choice

Nothing of Google's is loaded, asked or stored until the visitor allows Performance cookies (`lib/consent/`, the banner
`components/frame/CookieBanner.tsx`). Then one script, with every kind of consent refused but `analytics_storage`, no Google
signals and nothing for advertising. Turned off again, sending stops at once and the `_ga` cookies are deleted. The choice is
the cookie `paddock-cookie-choice` (12 months; `v=1&at=<when>&performance=1&advertising=0`), written by the page and given back
its 12 months, not a new date, as each page is loaded (`lib/supabase/middleware.ts`), since Safari keeps a script's cookie 7 days. A new
`COOKIE_CHOICE_VERSION` asks everybody again.

## Never personal

No name, email address, phone number or order number, in any event: `cleanEvent` drops a value that looks like one. An
address is sent without its query (but a campaign's `utm_…`) or what follows `#`, and with an order's, a booking's or a link's id
taken out (`page.ts`). `transaction_id` is the order's internal id.

## The events

Every one carries `journey` (session, private_hire, event, membership, pass, gift_card, shop, or other when it is none of these),
`page_location` and `page_referrer`. Money is in pounds, `currency` GBP. "Once" below is once for that visit to the page.

| Event | When | Its own parameters |
| --- | --- | --- |
| `page_view` | each page, once; it waits up to a second for the page's title. Sent by the site, never by Google's own history watch | `page_title` |
| `cta_click` | a button or card link inside a module, or in a list of cards; not a link in a paragraph | `cta_text`, `cta_destination` (a path, another site's address, `email` or `phone`), `module`, `page`, `position` (the module's place on the page, 1 first) |
| `book_open` | the booking panel opens | `opened_from` (a module's name, header, menu, footer, bag, page or address) |
| `book_view_chosen` | Public or Private pressed | `view` |
| `book_day_chosen` | a day pressed | `weekday`, `days_ahead` |
| `book_session_chosen` | a session pressed | `view`, `session_name`, `session_time`, `minutes`, `band` |
| `book_party_set` | Add to bag or Book now goes through, just before `add_to_cart` | `party_size`, `add_ons` |
| `view_item_list` | a list of products, events, memberships or passes comes into view, once | `item_list_name`, `items` |
| `select_item` | a card in such a list pressed | `item_list_name`, `items` |
| `view_item` | a product's, an event's or the gift card's page, once | `currency`, `value`, `items` |
| `item_option_chosen` | a size, an amount, a format, a plan, or monthly and yearly | `item_id`, `item_name`, `option`, `choice` |
| `add_to_cart` | something goes into the bag | `currency`, `value`, `items` |
| `view_cart` | the bag opens with something in it, once its prices are known | `currency`, `value`, `items` |
| `remove_from_cart` | a line taken out | `currency`, `value`, `items` |
| `begin_checkout` | the checkout opens with a priced bag, once | `currency`, `value`, `items` |
| `checkout_contact_done` | Contact is done, once | `contact` (signed_in, account_made, guest) |
| `add_shipping_info` | something is posted and its address is complete, once | `currency`, `value`, `items`, `shipping_tier` (standard, express) |
| `checkout_guests_done` | every guest is filled in, once | `guests` |
| `membership_offer_shown`, `membership_offer_taken` | the checkout's offer, once each | none; `items` |
| `add_payment_info` | a card is typed in full or a way to pay picked, once | `currency`, `value`, `items`, `payment_type` (card, saved_card, apple_pay, google_pay) |
| `pay_pressed` | Pay, once | `currency`, `value`, `payment_type` (or none) |
| `payment_failed` | each refusal | `reason`, a code |
| `purchase` | the confirmation, once for an order in this browser, whatever is loaded again | `currency`, `value` (the items after any discount, without postage), `items`, `transaction_id`, `shipping` |
| `sign_up` | the footer's newsletter sign-up goes through | `method` (newsletter) |
| `generate_lead` | the contact form is sent | `subject` |

An item: `item_id`, `item_name`, `item_category` (a journey, or add_on), `item_variant`, `price`, `quantity`, and in a list
`item_list_name` and `index`. A `purchase` is never sent from the receipt page, from another browser, or from an order opened
by its emailed link (`purchase.ts`).

## In the Google Analytics property

- **Data streams > the site > Enhanced measurement > Page views > Show advanced settings:** "Page changes based on browser
  history events" OFF. The site sends those views itself: with it on, each page after the first is counted twice.
- **Custom definitions, event scope**, each named as its parameter: `journey`, `cta_text`, `cta_destination`, `module`, `page`,
  `position`, `opened_from`, `view`, `weekday`, `days_ahead`, `session_name`, `session_time`, `minutes`, `band`, `party_size`, `add_ons`,
  `option`, `choice`, `contact`, `guests`, `payment_type`, `reason`, `subject`. The others have a dimension of Google's own.
- **Key events:** `purchase`, `generate_lead`, `sign_up`.

## The tests

`lib/analytics/analytics.test.ts`, `lib/consent/consent.test.ts`, `components/analytics/Analytics.stories.tsx`,
`components/frame/CookieBanner.stories.tsx`, `components/checkout/Checkout.stories.tsx`. Stories hear events through
`components/analytics/story-ear.ts`, and load nothing of Google's.
