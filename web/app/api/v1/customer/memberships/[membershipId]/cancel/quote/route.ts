import { customerMembershipCancelQuoteSchema, customerMembershipInputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { customerMembershipsGate } from '@/server/rules/customer/account-switch'
import { quoteCustomerMembershipCancel } from '@/server/rules/customer/membership-cancel'

/**
 * Brief W92g (the W92 plan's 5.2 "W92g"; R7, R8): what cancelling the signed-in customer's own membership would mean now:
 * the day it would end (W40's end date) and each payment still to be taken before then, or in `blocked` why it can't
 * be cancelled now (W40's own checks in M1's order, in the website's words). A read: nothing is written, and Stripe is
 * not asked. Another customer's membership, or one an unpaid checkout holds, is not found. Off unless ORDER_SWITCH names
 * `customer_memberships` and `membership_changes` (the gate).
 */
export const GET = defineRoute(
  { auth: 'customer', input: customerMembershipInputSchema, output: customerMembershipCancelQuoteSchema, gate: customerMembershipsGate },
  async ({ db, input, customer }) => quoteCustomerMembershipCancel(db, input.membershipId, customer)
)
