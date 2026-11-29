import { z } from 'zod'

// Brief W89b (W89a plan 2.4): the signed-in customer's own details, for the checkout's fields (shown filled in, and the
// ones the account holds shown disabled: backend log 10, "Details already held are shown in disabled fields") and
// later the account's Personal info. In its own file, exported last from index.ts, so the staff app's generated types
// keep the order of every earlier union.

export const customerDetailsInputSchema = z.object({})

export const customerDetailsOutputSchema = z.object({
  firstName: z.string(),
  lastName: z.string(),
  email: z.string(),
  phone: z.string().nullable(),
  /** "YYYY-MM-DD", or null when the account holds none (it is asked for when needed, and never over one held). */
  dateOfBirth: z.string().nullable(),
  /** The saved delivery address (UK), or null. */
  address: z.object({ line1: z.string(), line2: z.string().nullable(), city: z.string(), postcode: z.string() }).nullable(),
  /** The one saved card (brand and last four, as staff see them), or null. */
  savedCard: z.object({ brand: z.string().nullable(), last4: z.string() }).nullable(),
  /** The store credit balance, money as text ("12.00"). */
  storeCredit: z.string(),
})
export type CustomerDetailsOutput = z.infer<typeof customerDetailsOutputSchema>
