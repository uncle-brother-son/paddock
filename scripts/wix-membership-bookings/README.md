# The bookings members made on Wix with their membership (W136, WQ509)

The import wrote them as paid bookings of £0, so a member who moved one was asked for the full price, and one who cancelled got
nothing back. This makes them behave as a membership booking made here does. It runs once; a second run finds nothing to do.

    node scripts/wix-membership-bookings/index.mjs                            a dry run: reads, writes nothing
    node scripts/wix-membership-bookings/index.mjs --write                    the real run; prints its id
    node scripts/wix-membership-bookings/index.mjs --undo <run id>            what the undo would put back
    node scripts/wix-membership-bookings/index.mjs --undo <run id> --write    the undo

`--report <file>` writes the report to a new file too. It prints counts only. Push the Worker first: the move rule for these
bookings (`membershipOfCredit` in `bookings/move.ts`) comes with it.

## What is done

| Booking | What is written |
|---|---|
| Still to come, the member has a membership now | The booker's place is on the membership's credit (`redemption_source`, `pay_by`, `credit_period_id`). Guests' places get their session's band price, and `price_paid` is their sum |
| Cancelled online before the run, the same | The same, so the member has one more credit, if its month is still running |
| Still to come, no membership now, or "Nothing to pay on Wix" | Every place's price is taken off (`unit_price` NULL): the desk moves it for nothing, the website says to get in touch |
| Already started, private, checked in, paid for here, cancelled by staff | Nothing. Counted in the report |

## Nobody's credits left change

Wix's "sessions left" had already left these sessions out, and credits used here are counted from the bookings on the month. So the
month's allowance goes up by one for each booking put on it: one more allowed, one more used. The run checks every month's
credits left before and after, and stops with nothing written if any has moved, but for the ones given back.

- **The month** is the one the booking was made in on Wix. One made before the first month the import kept gets that earlier,
  ended month as a row of its own (an allowance of exactly what is booked on it), so the credit comes back to a month that is over:
  as here, it can't be used again.
- **`redeemed_membership_id` is left empty.** What follows a membership that stops being paid for (Payment needed, then the
  lapse sweep's cancel 72 hours later) goes by it, and these sessions were paid for on Wix. They stay confirmed, as before the run.

## The undo

It puts a run's bookings, places, allowances and added months back as they were (`updated_at` aside). One that has been moved,
cancelled or changed since stays as it is, its credit with it, and is counted. So does a credit given back that has been used.
The records are audit rows, `booking.wix_membership` and `booking.wix_membership_undone`, with the run's id as their request id.

Run the undo before another `import-wix --top-up` or its undo: both read the months this run changes.
