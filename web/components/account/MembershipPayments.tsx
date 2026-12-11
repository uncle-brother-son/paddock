'use client'

import { TextLink } from '@/components/ui/TextLink'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { paymentRows } from '@/lib/account/membership-payments'
import { markReceiptFromAccount } from '@/lib/account/receipt'
import { MEMBERSHIP_PAYMENTS_COPY as COPY } from '@/lib/account/words'

import { Fault, Loading } from './account-parts'
import { useAccountRead } from './useAccountRead'

/**
 * W94a (WQ255): the Membership page's payments, under the membership cards: every payment taken for the customer's
 * memberships, newest first (the first payment, each renewal, a failed one Stripe's retry took later, a plan change Stripe
 * charged for, a payment date change), each with its receipt. A failed try is never listed. Figma draws none: built as
 * Store credit's History card (1062:7815), on Surface/Card with 4px corners and 16px all round, "Payments" in Label 12 and
 * 16px on its items, 16px apart. An item is the card's own width, as a HistoryItem (a container query at 560px): wide, a
 * row of two halves 8px apart (the plan and what it was for, with the card and any refund 4px under it in Text/Muted
 * Primary | the day, and the figure at the right); narrow, one under the other, 8px apart. Under each, 8px down, View
 * receipt (Link 12): the payment's receipt page, or the order's receipt for a payment an order took (the tab marked, so
 * its Back comes into the account, as the order page's Download receipt does).
 *
 * Its own read (Stripe is asked, so it can come after the cards): the loading ring under its heading, and Try again in
 * its place when Stripe can't be read. With no payments the card is left out.
 */
export function MembershipPayments({
  token,
  ask = ACCOUNT_ASKS.membershipPayments,
}: {
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
  ask?: AccountAsks['membershipPayments']
}) {
  const { state, retry } = useAccountRead(ask, 'membership-payments', token)
  const rows = state.status === 'answer' ? paymentRows(state.answer.payments) : null
  if (rows && rows.length === 0) return null
  return (
    <section aria-labelledby="membership-payments" data-membership-payments={state.status} className="@container flex w-full flex-col items-start gap-16 rounded-s bg-surface-card p-16">
      <h2 id="membership-payments" className="text-label-12 text-text-primary">
        {COPY.payments}
      </h2>
      {state.status === 'loading' ? <Loading words={COPY.loading} /> : null}
      {state.status === 'fault' || state.status === 'not_found' ? <Fault onRetry={retry} /> : null}
      {rows ? (
        <ul className="flex w-full flex-col gap-16">
          {rows.map((row) => {
            const { href, orderId } = row.receipt
            return (
              <li key={row.key} data-payment-item="" className="flex flex-col items-start gap-8">
                <div className="flex w-full flex-col gap-8 @min-[560px]:flex-row">
                  <span className="flex flex-col gap-4 @min-[560px]:min-w-0 @min-[560px]:flex-1">
                    <span className="text-copy-12 text-text-primary">{row.words}</span>
                    {row.note ? <span className="text-copy-12 text-text-muted-primary">{row.note}</span> : null}
                  </span>
                  <span className="flex items-start gap-8 @min-[560px]:min-w-0 @min-[560px]:flex-1">
                    <time dateTime={row.day} className="min-w-0 flex-1 text-copy-12 text-text-primary">
                      {row.on}
                    </time>
                    <span className="shrink-0 text-copy-12 whitespace-nowrap text-text-primary">{row.amount}</span>
                  </span>
                </div>
                <TextLink href={href} size={12} {...(orderId ? { onPress: () => markReceiptFromAccount(orderId) } : {})}>
                  {COPY.viewReceipt}
                </TextLink>
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}
