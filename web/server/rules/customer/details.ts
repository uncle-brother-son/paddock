// Brief W89b (W89a plan 2.4): the signed-in customer's own details, for the checkout's fields. The customer is the
// token's (the route's `auth: 'customer'`), never the request's. A read: no money, nothing written.
import 'server-only'
import type { CustomerDetailsOutput } from '@/contracts'
import type { Queryable } from '@/server/db'

/**
 * W92j2 (WQ246): `$2` is the address the customer's sign-in has (its token's own), or null. The change is stuck when
 * another customer's record holds it, in any case: the refusal Change email and a sign-in's mend give
 * (email-change.ts, `changeEmailIn`), asked of the records as they are now. So it is never about anyone but this
 * customer (the sign-in's address on their own record is not "another"), and it stops once the record and the sign-in
 * agree again, or once no other record holds the address (the sign-in's next mend then finishes the change).
 */
const DETAILS_SQL = `
SELECT c.first_name, c.last_name, c.email, c.phone, c.date_of_birth::text AS date_of_birth,
       c.address_line1, c.address_line2, c.city, c.postcode,
       c.saved_card_brand, c.saved_card_last4, c.saved_payment_method_id, c.saved_card_exp_month, c.saved_card_exp_year,
       c.store_credit_balance::text AS store_credit_balance,
       EXISTS (SELECT 1 FROM customers o WHERE lower(o.email) = lower($2::text) AND o.id <> c.id) AS email_change_stuck
FROM customers c
WHERE c.id = $1::uuid`

interface DetailsRow {
  first_name: string
  last_name: string
  email: string
  phone: string | null
  date_of_birth: string | null
  address_line1: string | null
  address_line2: string | null
  city: string | null
  postcode: string | null
  saved_card_brand: string | null
  saved_card_last4: string | null
  saved_payment_method_id: string | null
  saved_card_exp_month: number | null
  saved_card_exp_year: number | null
  store_credit_balance: string
  email_change_stuck: boolean
}

const filled = (value: string | null): value is string => Boolean(value?.trim())

/**
 * GET /api/v1/customer/details. The saved address only when it is whole enough to post to (a first line, a town and a
 * postcode); the saved card only when there is one to charge (its payment method and its last four). W92j2 (WQ246):
 * `loginEmail`, the address the customer's sign-in has (the route's customer, from its token), for `emailChangeStuck`;
 * null says nothing is stuck (the Dashboard, which doesn't show it).
 */
export async function readCustomerDetails(db: Queryable, customerId: string, loginEmail: string | null): Promise<CustomerDetailsOutput> {
  const [row] = await db.query<DetailsRow>(DETAILS_SQL, [customerId, loginEmail])
  if (!row) throw new Error(`The signed-in customer ${customerId} was not found.`)
  const address =
    filled(row.address_line1) && filled(row.city) && filled(row.postcode)
      ? { line1: row.address_line1, line2: filled(row.address_line2) ? row.address_line2 : null, city: row.city, postcode: row.postcode }
      : null
  return {
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phone: filled(row.phone) ? row.phone : null,
    dateOfBirth: row.date_of_birth,
    address,
    // W92e: with its expiry (043), each part null until known.
    savedCard:
      filled(row.saved_payment_method_id) && filled(row.saved_card_last4)
        ? { brand: row.saved_card_brand, last4: row.saved_card_last4, expMonth: row.saved_card_exp_month, expYear: row.saved_card_exp_year }
        : null,
    storeCredit: Number(row.store_credit_balance).toFixed(2),
    emailChangeStuck: row.email_change_stuck === true,
  }
}
