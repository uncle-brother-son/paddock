'use client'

import { useRef } from 'react'

import { ReceiptFigure, ReceiptLine, ReceiptPaidBy, ReceiptPresses, ReceiptSheet, ReceiptState, ReceiptTop, ReceiptTotal, ReceiptTotals } from '@/components/checkout/ReceiptParts'
import { BackLink } from '@/components/ui/navigation/BackLink'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { membershipReceiptView } from '@/lib/account/membership-payments'
import { SECTION_PAGES } from '@/lib/account/sections'
import { MEMBERSHIP_PAYMENTS_COPY as COPY } from '@/lib/account/words'
import { RECEIPT_COPY } from '@/lib/confirmation/words'

import { Fault, HeadingKeepsFocus, Loading } from './account-parts'
import { useAccountRead } from './useAccountRead'

/**
 * W94a (WQ255): a membership payment's printable receipt (/account/membership/receipts/<number>: a renewal, a retried
 * payment that went through, a plan change Stripe charged for, or a first payment Stripe took itself). Figma draws none:
 * it is the order's receipt (components/checkout/Receipt.tsx), from the same parts, on a page of its own (AccountShell
 * draws no menu beside it: `isReceiptPage`), in Light: the club and its address, "Receipt", its number (Stripe's invoice
 * number, as Stripe's own emails give it) with the day it was taken, who it was for, one line (the plan, the time it paid
 * for, what it was with its figure), "Total paid", how it was paid, and whether it has gone back since. W94b (WQ263): with
 * the order receipt's VAT number and VAT line (the Worker's figure, on what the invoice charged). On paper only the
 * receipt is there.
 *
 * Only the signed-in customer's own: anyone else's, a number that is no payment's, a failed try and a closed account's are
 * "not found", in the Worker's words. Not drawn: that, Stripe not answering (Try again), and the read, as the account's
 * order page draws its own (a heading for a screen reader, which keeps the focus the page's arrival gave it until the
 * receipt's own heading takes it: HeadingKeepsFocus).
 */
export function MembershipReceipt({
  number,
  token,
  ask = ACCOUNT_ASKS.membershipReceipt,
}: {
  number: string
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
  ask?: AccountAsks['membershipReceipt']
}) {
  const { state, retry } = useAccountRead((login) => ask(login, number), `membership-receipt:${number}`, token)
  const view = state.status === 'answer' ? membershipReceiptView(state.answer) : null
  const page = useRef<HTMLDivElement>(null)

  return (
    <div ref={page} data-membership-receipt={state.status} className="flex flex-1 flex-col">
      <HeadingKeepsFocus page={page} />
      {view ? (
        <ReceiptSheet>
          <ReceiptTop reference={view.reference} date={view.date} firstName={view.firstName} email={view.email} />

          <div className="flex flex-col gap-32">
            <ReceiptLine type="membership" title={view.title} meta={view.meta}>
              <ReceiptFigure label={view.row.label} value={view.row.value} />
            </ReceiptLine>
          </div>

          <div className="flex flex-col gap-32 break-inside-avoid">
            <ReceiptTotals vat={view.vat}>
              <ReceiptTotal label={view.total.label} value={view.total.value} />
            </ReceiptTotals>
            <ReceiptPaidBy paidBy={view.paidBy} refundNote={view.refundNote} />
          </div>

          <ReceiptPresses back={SECTION_PAGES.membership.path} backWords={COPY.backToMembership} />
        </ReceiptSheet>
      ) : (
        <ReceiptState state={state.status}>
          <div className="mx-auto flex w-full max-w-[692px] flex-col items-start gap-32">
            <h1 className="sr-only">{RECEIPT_COPY.receipt}</h1>
            {state.status === 'loading' ? (
              <Loading words={COPY.loadingReceipt} />
            ) : (
              <>
                <BackLink href={SECTION_PAGES.membership.path}>{COPY.backToMembership}</BackLink>
                {state.status === 'not_found' ? (
                  <p role="status" className="text-copy-14 text-text-primary">
                    {state.message ?? COPY.notFound}
                  </p>
                ) : (
                  <Fault onRetry={retry} />
                )}
              </>
            )}
          </div>
        </ReceiptState>
      )}
    </div>
  )
}
