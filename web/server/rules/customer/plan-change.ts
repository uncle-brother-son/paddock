// Brief W96: a signed-in member changes their own plan, and undoes a change still to come, as the three customer routes call them.
// The rule is the desk's own (memberships/plan-change.ts) on the customer channel: only their own membership, only the plans the
// website shows, and no permission asked. This file only puts the rule's words into the customer's (plan-change-words.ts), so
// nothing of staff's or of Stripe's reaches the website; the rule's own go to the log.
import 'server-only'
import type { CustomerContext, PlanChangeInput, PlanChangeOutput, PlanChangeQuote, PlanChangeRefusal, PlanChangeUndoOutput } from '@/contracts'
import type { Db, Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { changePlan, planChangeQuote, undoPlanChange, type PlanChangeOptions } from '@/server/rules/memberships/plan-change'
import type { PlanChangeTarget } from '@/server/rules/memberships/plan-change-options'
import { CUSTOMER_PLAN_CHANGE_WORDS as WORDS, customerPlanChangeRefusal, planChangeRefusalWords } from './plan-change-words'

export interface CustomerPlanChangePress extends Pick<PlanChangeOptions, 'requestId' | 'startedAt' | 'stripe' | 'now'> {
  customer: CustomerContext
}

const optionsFor = ({ customer, ...rest }: CustomerPlanChangePress): PlanChangeOptions => ({ ...rest, actor: { channel: 'customer', id: customer.customerId }, words: planChangeRefusalWords })

function forCustomer(err: unknown): unknown {
  if (!(err instanceof ApiError)) return err
  const { reason = 'refused', action, held, quote } = (err.details ?? {}) as Partial<PlanChangeRefusal>
  return customerPlanChangeRefusal(err.code, reason, { ...(action ? { action } : {}), ...(held ? { held } : {}), ...(quote ? { quote } : {}), logDetail: `${reason}: ${err.logDetail ?? err.message}` })
}

const confirmingOf = (confirming: unknown): { message: string } | null => (confirming ? { message: WORDS.confirming } : null)

export async function quoteCustomerPlanChange(db: Queryable, membershipId: string, target: PlanChangeTarget | null, customer: CustomerContext): Promise<PlanChangeQuote> {
  try {
    return await planChangeQuote(db, membershipId, target, { actor: { channel: 'customer', id: customer.customerId }, words: planChangeRefusalWords })
  } catch (err) {
    throw forCustomer(err)
  }
}

/** `emails`: what its route sends now; none while Stripe is still to follow. */
export async function changeCustomerPlan(db: Db, membershipId: string, input: PlanChangeInput, press: CustomerPlanChangePress): Promise<{ answer: PlanChangeOutput; emails: string[] }> {
  try {
    const { output, emails } = await changePlan(db, membershipId, input, optionsFor(press))
    return { answer: { ...output, confirming: confirmingOf(output.confirming) }, emails }
  } catch (err) {
    throw forCustomer(err)
  }
}

export async function undoCustomerPlanChange(db: Db, membershipId: string, changeId: string, press: CustomerPlanChangePress): Promise<{ answer: PlanChangeUndoOutput; emails: string[] }> {
  try {
    const { output, emails } = await undoPlanChange(db, membershipId, changeId, optionsFor(press))
    return { answer: { ...output, confirming: confirmingOf(output.confirming) }, emails }
  } catch (err) {
    throw forCustomer(err)
  }
}
