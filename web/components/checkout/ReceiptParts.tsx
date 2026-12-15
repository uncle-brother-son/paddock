'use client'

import type { ReactNode } from 'react'

import { Button, ButtonLabel, SMALL_SECONDARY_LINK } from '@/components/ui/buttons/Button'
import { SiteLink } from '@/components/ui/SiteLink'
import { BusyNote } from '@/components/ui/Spinner'
import { CLUB_ADDRESS } from '@/lib/confirmation/calendar'
import { RECEIPT_COPY as COPY } from '@/lib/confirmation/words'

// W94a: the order receipt's parts (W90c, WQ134), moved here from Receipt.tsx as they were, so a membership payment's
// receipt (WQ255, components/account/MembershipReceipt.tsx) is the same page: the same column, type, Light theme and print.

/** The header lies over the top of the page (57px on a phone, 73px from 768px), with the confirmation's 80px under it. On paper there is no header. */
const PAGE = 'flex-1 bg-surface-primary px-16 pt-[calc(57px_+_var(--spacing-80))] pb-120 md:pt-[calc(73px_+_var(--spacing-80))] print:p-0'

/** The receipt's page with no receipt on it (`state`: why). */
export function ReceiptState({ state, children }: { state: string; children: ReactNode }) {
  return (
    <div data-theme="light" data-receipt-state={state} className={PAGE}>
      {children}
    </div>
  )
}

/** The page while the receipt is read: the loading ring, with its words for a screen reader. */
export function ReceiptWaiting({ words }: { words: string }) {
  return (
    <ReceiptState state="loading">
      <BusyNote busy words={words} />
    </ReceiptState>
  )
}

/** The receipt's page, in Light, and its column. On paper only the receipt is there (app/globals.css, `data-receipt`). */
export function ReceiptSheet({ children }: { children: ReactNode }) {
  return (
    <div data-theme="light" data-receipt="" className={PAGE}>
      <div className="mx-auto flex w-full max-w-[692px] flex-col gap-64 print:max-w-none print:gap-32">{children}</div>
    </div>
  )
}

/**
 * The top: the club and its address, "Receipt", its reference ("Order number: PAD-10482") with its date, and who it was for.
 * W92z2 (N-closed-order-link): no email line for an order whose customer has closed their account (the read gives none).
 * W94b (WQ258a): the club's VAT number under its address, as the address is written (not drawn: Figma draws no receipt).
 */
export function ReceiptTop({ reference, date, firstName, email }: { reference: string; date: string | null; firstName: string | null; email: string | null }) {
  return (
    <div className="flex flex-col gap-32">
      <div className="flex flex-col gap-8">
        <p className="text-label-12 text-text-primary">{COPY.club}</p>
        <p className="text-copy-12 text-text-muted-primary">{CLUB_ADDRESS}</p>
        <p data-receipt-vat-number="" className="text-copy-12 text-text-muted-primary">
          {COPY.vatNumber}
        </p>
      </div>
      <h1 className="text-h1 text-text-primary">{COPY.receipt}</h1>
      <div className="flex flex-col gap-8">
        <p className="text-label-12 text-text-primary">{reference}</p>
        {date ? <p className="text-copy-12 text-text-muted-primary">{date}</p> : null}
      </div>
      <div className="flex flex-col gap-8">
        <p className="text-label-12 text-text-primary">{COPY.billedTo}</p>
        <p className="text-copy-12 text-text-muted-primary">{firstName}</p>
        {email ? <p className="text-copy-12 text-text-muted-primary">{email}</p> : null}
      </div>
    </div>
  )
}

/** One of a line's figures, or the totals': what it is at the left, its figure at the right (none: a private hire's places, WQ199). */
export function ReceiptFigure({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex items-start gap-8">
      <dt className="min-w-0 flex-1 text-copy-12 text-text-primary">{label}</dt>
      <dd className="shrink-0 text-copy-12 whitespace-nowrap text-text-primary">{value}</dd>
    </div>
  )
}

/** The total, a size up, 4px further down. */
export function ReceiptTotal({ label, value }: { label: string; value: string }) {
  return (
    <div className="mt-4 flex items-start gap-8">
      <dt className="min-w-0 flex-1 text-copy-14 text-text-primary">{label}</dt>
      <dd className="shrink-0 text-copy-14 whitespace-nowrap text-text-primary">{value}</dd>
    </div>
  )
}

/**
 * W94b (WQ263): the totals (`children`: their figures, the total last) and, 8px under the total, the VAT line
 * ("Includes VAT at 20%: £7.50", or "No VAT on this receipt"), muted as the address is (not drawn: Figma draws no receipt).
 */
export function ReceiptTotals({ vat, children }: { vat: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-8">
      <dl data-receipt-totals="" className="flex flex-col gap-8">
        {children}
      </dl>
      <p data-receipt-vat="" className="text-copy-12 text-text-muted-primary">
        {vat}
      </p>
    </div>
  )
}

/** A line of the receipt (`type`: what it is): its title, the muted line under it, and its figures. Kept whole on paper. */
export function ReceiptLine({ type, title, meta, children }: { type: string; title: string; meta: string | null; children: ReactNode }) {
  return (
    <div data-receipt-line={type} className="flex flex-col gap-12 break-inside-avoid">
      <div className="flex flex-col gap-8">
        <h2 className="text-label-12 text-text-primary">{title}</h2>
        {meta ? <p className="text-copy-12 text-text-muted-primary">{meta}</p> : null}
      </div>
      <dl className="flex flex-col gap-8">{children}</dl>
    </div>
  )
}

/** How it was paid ("Paid by Visa •••• 1234"), and whether it has gone back since, in whole or in part. */
export function ReceiptPaidBy({ paidBy, refundNote }: { paidBy: string | null; refundNote: string | null }) {
  return (
    <div className="flex flex-col gap-8">
      {paidBy ? (
        <p data-receipt-paid-by="" className="text-copy-12 text-text-primary">
          {paidBy}
        </p>
      ) : null}
      {refundNote ? <p className="text-copy-12 text-text-muted-primary">{refundNote}</p> : null}
    </div>
  )
}

/** Print (the browser's own: it saves a PDF too) and the way back; neither on paper. */
export function ReceiptPresses({ back, backWords }: { back: string; backWords: string }) {
  return (
    <div className="flex flex-wrap gap-16 print:hidden">
      <Button onClick={() => window.print()}>{COPY.print}</Button>
      <SiteLink href={back} className={SMALL_SECONDARY_LINK}>
        <ButtonLabel>{backWords}</ButtonLabel>
      </SiteLink>
    </div>
  )
}
