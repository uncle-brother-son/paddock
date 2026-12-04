'use client'

import { useLenis } from 'lenis/react'
import type { MouseEvent } from 'react'

import type { Problem } from '@/lib/checkout/check'
import { CHECKOUT_COPY as COPY } from '@/lib/checkout/words'
import { DURATION_LONG, EASE_SMOOTH } from '@/lib/motion/tokens'

/**
 * Figma's three types: the problems with Pay; a payment the bank didn't confirm; a total changed at Pay. W90b: a
 * payment that wasn't taken has the Worker's own words when it gives them (a membership that couldn't be set up, a
 * card that couldn't be saved: `message`), and any other refusal is its words alone (`words`), drawn as the other
 * one-line types are. W90d2 (WQ174): a card the bank refused is this type too, with the page's own sentence as its
 * `message` ("Nothing has been charged. Please try again or use another card."); Figma's sentence stays for a 3D
 * Secure check that wasn't completed.
 */
export type CheckoutNoticeContent =
  | { type: 'errors'; problems: readonly Problem[] }
  | { type: 'payment not confirmed'; message?: string }
  | { type: 'total changed'; total: string }
  | { type: 'words'; message: string }

type Lenis = ReturnType<typeof useLenis>

/** The fixed header's height (it comes back as the page scrolls up to a field), and a 24px gap below it. */
const headerRoom = (): number => (document.querySelector<HTMLElement>('.frame-fixed-header')?.offsetHeight ?? 0) + 24

/**
 * A link to a field (W90a3): focus goes in it at once, and the page glides to it with Lenis over the long duration on
 * the one curve, the field in the middle of the window and never under the header; with reduced motion (Lenis is not
 * running) the page jumps there.
 */
function toField(event: MouseEvent<HTMLAnchorElement>, fieldId: string, lenis: Lenis) {
  if (goToField(fieldId, lenis)) event.preventDefault()
}

/**
 * Takes someone to a field as a link above Pay does (W90a3). W90d8 (WQ191): Pay uses it too, for the code an email on
 * file owes. False: the field isn't on the page.
 */
export function goToField(fieldId: string, lenis: Lenis): boolean {
  const field = document.getElementById(fieldId)
  if (!field) return false
  field.focus({ preventScroll: true })
  if (!lenis) {
    field.scrollIntoView({ block: 'center' })
    return true
  }
  const middle = (window.innerHeight - field.getBoundingClientRect().height) / 2
  // The page may have grown since Lenis last measured it (the notice itself, an answer just drawn): measured now, or
  // it would stop short at the old end.
  lenis.resize()
  lenis.scrollTo(field, { offset: -Math.max(headerRoom(), middle), duration: DURATION_LONG, easing: EASE_SMOOTH })
  return true
}

/**
 * Figma "CheckoutNotice" (05 Modules > Checkout, 1166:11851): words above the Pay button in Text/Error, with no box.
 * Type=errors: "Please check the following before you pay:" in Copy 12, then each problem as a Link 12 in Text/Error
 * in a bulleted list (18px in, as drawn), each going to its field (backend log 17). Type=payment not confirmed and
 * Type=total changed: one line in Copy 12. It is read out when it appears (`role="alert"`): Figma draws nothing for
 * that, and nothing about it shows.
 */
export function CheckoutNotice({ notice }: { notice: CheckoutNoticeContent }) {
  const lenis = useLenis()
  if (notice.type === 'errors') {
    return (
      <div role="alert" data-checkout-notice="errors" className="flex flex-col gap-8">
        <p className="text-copy-12 text-text-error">{COPY.checkBeforePay}</p>
        <ul className="list-disc text-copy-12 text-text-error [text-box-trim:none]">
          {notice.problems.map((problem) => (
            <li key={problem.path} className="ms-[18px] text-copy-12 text-text-error [text-box-trim:none]">
              <a href={`#${problem.fieldId}`} onClick={(event) => toField(event, problem.fieldId, lenis)} className="text-link-12 text-text-error [text-box-trim:none]">
                {problem.message}
              </a>
            </li>
          ))}
        </ul>
      </div>
    )
  }
  const words = notice.type === 'total changed' ? COPY.totalChanged(notice.total) : notice.type === 'words' ? notice.message : (notice.message ?? COPY.paymentNotConfirmed)
  return (
    <div role="alert" data-checkout-notice={notice.type}>
      <p className="text-copy-12 text-text-error">{words}</p>
    </div>
  )
}
