# The import from Wix (brief W110)

Brings the Wix customers, monthly plans, packages, future bookings and gift cards into our database. It sends no emails, tells Klaviyo and analytics nothing, and never touches Stripe.

Run it from the paddock repo. Migration 055 must be applied before a real run; a dry run works without it. Migration 057 (the timetable from 20 December) goes before the real run too: the import finds its sessions by 057's times.

| What | Command |
|---|---|
| Dry run (writes nothing) | `node scripts/import-wix/index.mjs <folder>` |
| Real run | `node scripts/import-wix/index.mjs <folder> --write` |
| What an undo would take out | `node scripts/import-wix/index.mjs --undo <batch id>` |
| The undo | `node scripts/import-wix/index.mjs --undo <batch id> --write` |
| The top-up, a dry run (W125) | `node scripts/import-wix/index.mjs <folder> --top-up` |
| The top-up, for real | `node scripts/import-wix/index.mjs <folder> --top-up --write` |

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
- A second run without `--top-up` adds only what is new. It changes nothing that was imported before, even if the Wix file has changed since.
- Each run that writes something prints its batch id and the command that undoes it.
- The undo removes every row that batch made. It keeps, and lists, anything used here since: money taken or given, a Stripe subscription, or a real customer who has signed in. Customers who were here before the import are never touched.

## The top-up (W125)

A second, small import of what was made or changed on Wix after the main import read it. It is refused until something has been imported.

Its folder is a new one, with the same four files. Plans: every current one again (Wix can't list only the changed ones). Bookings: the ones made or changed since, **whatever their status**, so a cancelled one is in it. Gift cards: at least the ones made or changed since, with their codes. Customers: the ones made or changed since, or only the column names.

**Pull it before the Wix plans are cancelled.** Afterwards every member reads as leaving, and a new one isn't listed at all.

| On Wix since the main import | What the top-up does |
|---|---|
| Something new | Adds it, as the main import would |
| A booking moved, resized or paid for | Changes it here, under the same id, and gives its old places back |
| A booking cancelled | Takes it out here and gives its places back. No email and no store credit: Wix deals with the refund |
| A session used on a membership or pass, a membership renewed, a gift card spent | Changes the number left, and the renewal date |
| A membership cancelled, paused, ended or missing from the file | Nothing: listed for a person |
| Anything that somebody has used here since | Nothing: listed for a person |
| A 90-minute booking changed or cancelled | Nothing: listed for a person |

- The report starts with every record and what is done with it. `FULL` and `CLASH` mark a booking on a session with no room, or at the same time as another one. Both are still brought in.
- More than ten bookings cancelled, or more than ten memberships and passes cancelled, ended or missing, stops the run: it is more likely a wrong pull. `--many` lets it through.
- Running it again with the same folder changes nothing.
- Its undo takes out what it added and what it changed. Run the main folder again after it (without `--top-up`) to bring the changed ones back as they were. A booking cancelled on Wix stays out.

## The 90-minute bookings and the moved ones (W114)

- Only the four agreed (`NINETY` in `plan.mjs`) come across. 27 December 10:45 (public), 27 December 14:00 and 28 December 10:45 (private) each get a session of their own, 90 minutes long. A public one holds only the people booked on it. 3 January 10:45 goes into the 60-minute session at 10:45, and the report gives what Wix took, for staff to give the difference as store credit. Any other 90-minute booking is left out and listed.
- If the club has a session of that type at that start with nobody on it, it becomes the 90-minute one, and the undo gives it its hour back. If somebody is on it, the booking joins them and the report says so.
- Every other open session the 90-minute one runs into that day is closed, of any type and length (`Wix 90-minute session, HH:MM to HH:MM`). One with somebody on it, now or from the same run, is left open and listed. The undo reopens only the ones still closed for that reason.
- `MOVES` in `plan.mjs`: the 60-minute bookings at a time the new timetable doesn't have, moved with the client's yes (3 January 17:00 to 17:30, and 18:15 to 18:45). `sundayMoves` (W128) does the same for public bookings on every Sunday from 10 January to the last day sessions are made (`sessions_made_up_to`): 14:30 to 15:00, 17:00 to 17:30 and 18:15 to 18:45. Each is brought in at its new time. The Worker sends it the usual "Your booking has moved" email, once, when `wix_emails` is turned on, never before. Any other booking at a time with no session is a one-off, as before, listed for staff.

## The eight special days (W114b)

20, 21, 25, 26, 27, 28 and 31 December and 1 January copy Wix exactly (migration 057, WQ396): public sessions at Wix's public times, Private 60 min only at Wix's free private times, and no Private 120 min. There is one sauna, so the two never overlap.

- What was already booked on Wix those days (the privates, the 90-minute sessions, the Winter Solstice and Women's Only specials) comes in as one-off sessions, as any booking at a time with no session does. 057 leaves those times empty, so they run into nothing.
- A private booked on Wix at one of the free private times joins 057's Private 60 min session there (a booking joins the session of its type at its start), so no one-off is made for it.
- The Winter Solstice special (21 December 15:45) is sold on Wix as two hours, and comes in as a 60-minute public session (15:45 to 16:45). 057 has nothing from 16:45 to 18:00 that day, so nothing is sold into the second hour.

## The rehearsal set

`rehearsal/` holds ten made-up people, all at `wayne+wixN@unclebrotherson.com`, with one of each case. W114 adds a 90-minute private hire on 16 January at 10:00, which counts only in the rehearsal and closes that morning's sessions, and a booking on 3 January at 17:00 that is moved to 17:30. It can be run for real and then undone. Files that mix these addresses with any others are refused.

The rehearsal's dates are fixed, so it is meant for the days before 19 December 2026.

## The emails

Emails about an imported membership or pass wait for `email_settings.wix_emails`, which is off. Emails already owed about one are held until it is on.

The same switch starts the clock for a member whose payment date comes with no card. While it is off, nothing ends and no booking becomes Payment needed. Once it is on, they have three days to add a card.
