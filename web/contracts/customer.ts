import { z } from 'zod'

/** The signed-in website customer, as established by customer auth on /api/v1/customer requests. */
export const customerContextSchema = z.object({
  customerId: z.string(),
  authUserId: z.string(),
  /** The email the customer's record holds. */
  email: z.string(),
  /**
   * W92j2 (WQ246): the address the sign-in has, as its token says (the token's own `email` claim, trimmed, in small
   * letters), or null when it has none. Only Personal info's stuck email change reads it.
   */
  loginEmail: z.string().nullable(),
})
export type CustomerContext = z.infer<typeof customerContextSchema>
