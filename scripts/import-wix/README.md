# The import from Wix (brief W110)

Brings the Wix customers, monthly plans, packages, future bookings and gift cards into our database. It sends no emails, tells Klaviyo and analytics nothing, and never touches Stripe.

Run it from the paddock repo. Migration 055 must be applied before a real run; a dry run works without it.

| What | Command |
|---|---|
| Dry run (writes nothing) | `node scripts/import-wix/index.mjs <folder>` |
| Real run | `node scripts/import-wix/index.mjs <folder> --write` |
| What an undo would take out | `node scripts/import-wix/index.mjs --undo <batch id>` |
| The undo | `node scripts/import-wix/index.mjs --undo <batch id> --write` |

Add `--report <file>` to any of them to keep the report in a new file as well. It never writes over a file that is there. The report has counts and Wix ids only, so it can be kept beside the brief's logs.

It uses the database connection in `web/.env.local`, or the one in `IMPORT_DATABASE_URL`.

## The folder

| File | Columns it needs |
|---|---|
| `customers-all-v1.csv` | `First Name`, `Last Name`, `Email 1`, `Phone 1`, `Created At (UTC+0)`, `Email subscriber status`, `SMS subscriber status` |
| `wix-current-plans.csv` | `orderId`, `plan`, `status`, `pay`, `created`, `start`, `end`, `nextPayment`, `autoRenewCanceled`, `recurring`, `email`, `sessionsLeft` |
| `wix-future-bookings.csv` | `id8` or `id`, `status`, `pay`, `payOption`, `startUTC`, `title`, `people`, `email`, `created` |
| `wix-giftcards.csv` | a code, a balance and an expiry column |
| `wix-giftcards-live.csv` | the same cards without their codes: used alone until `wix-giftcards.csv` comes, then only to fill in what that file leaves out |

The bookings file may also have:

- `first name`, `last name` and `phone`: used for a booker the contacts have no name or phone for;
- `amount` (or `price`, `total`, `amount paid`, `paid`): what Wix took for the whole booking. Without it, a booking paid on Wix is recorded at £0, so cancelling it gives no store credit.

These files hold real customer data. They stay outside both git repos.

## Running it again, and undoing it

- A run is one transaction: everything is written or nothing is.
- A second run adds only what is new. It changes nothing that was imported before, even if the Wix file has changed since.
- Each run that writes something prints its batch id and the command that undoes it.
- The undo removes every row that batch made. It keeps, and lists, anything used here since: money taken or given, a Stripe subscription, or a real customer who has signed in. Customers who were here before the import are never touched.

## The rehearsal set

`rehearsal/` holds ten made-up people, all at `wayne+wixN@unclebrotherson.com`, with one of each case. It can be run for real and then undone. Files that mix these addresses with any others are refused.

The rehearsal's dates are fixed, so it is meant for the days before 19 December 2026.

## The emails

Emails about an imported membership or pass wait for `email_settings.wix_emails`, which is off. Emails already owed about one are held until it is on.

The same switch starts the clock for a member whose payment date comes with no card. While it is off, nothing ends and no booking becomes Payment needed. Once it is on, they have three days to add a card.
