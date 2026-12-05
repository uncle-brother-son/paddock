// Brief W89b (W89a plan 2.4): the signed-in customer's own details, for the checkout's fields. The customer is the
// token's (the route's `auth: 'customer'`), never the request's. A read: no money, nothing written.
import 'server-only'
import type { CustomerDetailsOutput } from '@/contracts'
import type { Queryable } from '@/server/db'

const DETAILS_SQL = `
SELECT c.first_name, c.last_name, c.email, c.phone, c.date_of_birth::text AS date_of_birth,
       c.address_line1, c.address_line2, c.city, c.postcode,
       c.saved_card_brand, c.saved_card_last4, c.saved_payment_method_id, c.saved_card_exp_month, c.saved_card_exp_year,
       c.store_credit_balance::text AS store_credit_balance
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
}

const filled = (value: string | null): value is string => Boolean(value?.trim())

/**
 * GET /api/v1/customer/details. The saved address only when it is whole enough to post to (a first line, a town and a
 * postcode); the saved card only when there is one to charge (its payment method and its last four).
 */
export async function readCustomerDetails(db: Queryable, customerId: string): Promise<CustomerDetailsOutput> {
  const [row] = await db.query<DetailsRow>(DETAILS_SQL, [customerId])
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
  }
}
