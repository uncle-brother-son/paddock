# The paper gift vouchers (brief W127, WQ442)

Run once, on launch night: the club's register of paper gift vouchers (an .xlsx, one tab for each value) as gift cards here, with the same codes. On Wix each code was a single-use coupon. The codes are money: no report, message or ledger row has one. A voucher is named by its tab and row ("£20 row 5").

Run it from the paddock repo.

| What | Command |
|---|---|
| Dry run (writes nothing) | `node scripts/paper-vouchers/index.mjs <register.xlsx>` |
| Real run | `node scripts/paper-vouchers/index.mjs <register.xlsx> --write` |
| Which were used on Wix since, a dry run | `node scripts/paper-vouchers/index.mjs <register.xlsx> --used <wix file>` |
| Switch those off here | `node scripts/paper-vouchers/index.mjs <register.xlsx> --used <wix file> --write` |
| The undo | `node scripts/import-wix/index.mjs --undo <batch id> --write` |

Add `--report <file>` to either to keep the report in a new file. The connection is the Wix import's (`web/.env.local`, or `IMPORT_DATABASE_URL`).

| In the register | Here |
|---|---|
| Green, with an issue date (sold) | A gift card for its value, until six months after that date |
| Green, no issue date (written on a card, not sold) | The same, voided: nobody can spend it. Its expiry is the day it was made, so it has passed |
| Not green | Left out |

- **Selling an unsold one:** Reactivate on the Gift Cards page, with 6 months. Reactivate counts from today on a card whose expiry has passed (Q47), so its six months start that day.
- The whole register is refused for one row it can't trust: a code in use here already (a gift card's or a promo code's), twice in the register, or in another form; a value that isn't its tab's; a sale that isn't green, is still to come, or has another expiry.
- It refuses to run twice. The undo, the Wix import's own, keeps and lists a card that was spent or that staff have done something with. After a clean undo it can be run again.
- **Used on Wix since:** the file comes from a read of Wix's coupons that gives no code: how many coupons, a checksum of all their codes, and a hash of each used one. The checksum must match the register, so a read that missed a coupon is refused. A used one's gift card is voided and emptied (Reactivate would otherwise bring its money back), and its name becomes "Paper voucher (used on Wix)". One that was spent here too is listed as SPENT TWICE. It can be run as often as needed.

Tests: `web/server/rules/testing/paper-vouchers.test.ts`.
