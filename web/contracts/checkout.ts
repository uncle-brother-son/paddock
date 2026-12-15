import { z } from 'zod'

// Brief W89b (W89a plan 2.4): the signed-in customer's own details, for the checkout's fields (shown filled in, and the
// ones the account holds shown disabled: backend log 10, "Details already held are shown in disabled fields") and
// later the account's Personal info. In its own file, exported last from index.ts, so the staff app's generated types
// keep the order of every earlier union.

/** Nothing is sent (the customer is the token's). W92z2 (N-routes 2): strict, so anything in the query is refused (400). */
export const customerDetailsInputSchema = z.strictObject({})

export const customerDetailsOutputSchema = z.object({
  firstName: z.string(),
  lastName: z.string(),
  email: z.string(),
  phone: z.string().nullable(),
  /** "YYYY-MM-DD", or null when the account holds none (it is asked for when needed, and never over one held). */
  dateOfBirth: z.string().nullable(),
  /** The saved delivery address (UK), or null. */
  address: z.object({ line1: z.string(), line2: z.string().nullable(), city: z.string(), postcode: z.string() }).nullable(),
  /**
   * The one saved card (brand and last four, as staff see them), or null. W92e (Personal info's SavedCard, "Expires
   * 08/28"): its expiry as Stripe gave it (043: the month 1-12 and the four-digit year), each null until it is known (a
   * card saved before 043 has none until the card-expiry fill reads it).
   */
  savedCard: z.object({ brand: z.string().nullable(), last4: z.string(), expMonth: z.number().int().nullable(), expYear: z.number().int().nullable() }).nullable(),
  /** The store credit balance, money as text ("12.00"). */
  storeCredit: z.string(),
  /**
   * W92j2 (WQ246, the W92j review's S1): the customer's email change is stuck: their sign-in has an address that another
   * customer's record holds, so their own record can't take it (Personal info says so, and to contact the club). False
   * once the record and the sign-in agree again, or once no other record holds the address (the next sign-in finishes
   * the change).
   */
  emailChangeStuck: z.boolean(),
})
export type CustomerDetailsOutput = z.infer<typeof customerDetailsOutputSchema>
