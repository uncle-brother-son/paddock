'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState, type ReactNode } from 'react'
import { useStore } from 'zustand'

import { useTrackOnce } from '@/components/analytics/useTracked'
import { Icon } from '@/components/brand/Icon'
import { PurchaseCard } from '@/components/components/cards/PurchaseCard'
import { useAccount } from '@/components/frame/useAccount'
import { LinkButton } from '@/components/modules/checkout/parts'
import { ButtonLabel, SecondaryButton, SMALL_PRIMARY_BUTTON, SMALL_SECONDARY_LINK } from '@/components/ui/buttons/Button'
import { SiteLink } from '@/components/ui/SiteLink'
import { BusyNote } from '@/components/ui/Spinner'
import { ACCOUNT_ADDRESS } from '@/lib/account/sections'
import { reportPurchase } from '@/lib/analytics/purchase'
import { saveCalendarFile } from '@/lib/confirmation/calendar'
import { beforeYouArrive, confirmationSections, confirmationTotals, hasVisit, pictureAsk, picturedCard, type PurchaseCardView } from '@/lib/confirmation/order'
import { asksForPictures, NO_PICTURES, type AskPictures, type OrderPictures } from '@/lib/confirmation/pictures'
import { CONFIRMATION_COPY as COPY } from '@/lib/confirmation/words'
import { signIn } from '@/lib/frame/sign-in'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'
import { CHECKOUT_ADDRESS, receiptAddress } from '@/lib/routes/checkout'
import { bagStore } from '@/lib/shop/bag'

import { BeforeYouArrive, FindUs, SaveYourDetails, SectionTitle } from './confirmation-parts'
import { useOrderRead, type OrderReadSeams, type OrderState } from './useOrderRead'

export type ConfirmationProps = OrderReadSeams & {
  /** The order, from the page's address. */
  orderId: string
  /**
   * The club's address that "Get help with this order" writes to (W89a plan L23: the one the confirmation email's own
   * Get help uses); null: none is set, and the button is not drawn.
   */
  helpEmail: string | null
  /** How the cards' pictures are asked for once the order is read (lib/confirmation/pictures.ts). */
  askPictures: AskPictures
}

/** The header lies over the top of the page (57px on a phone, 73px from 768px); Figma's Body starts 80px under it. */
const PAGE = 'flex-1 bg-surface-primary px-16 pt-[calc(57px_+_var(--spacing-80))] pb-120 md:pt-[calc(73px_+_var(--spacing-80))]'

/** Figma's Main: 692px wide in the middle of the window, the window's width less its margins on a phone. */
const MAIN = 'mx-auto flex w-full max-w-[692px] flex-col gap-64'

/** A state Figma draws no frame for: a heading in the page's own type, its words, and what can be done about it. */
function Plain({ title, words, children, busy = null }: { title: string; words: string | null; children?: ReactNode; busy?: string | null }) {
  return (
    <div data-theme="dark" data-confirmation="plain" className={PAGE}>
      <div className={MAIN}>
        <div className="flex flex-col items-start gap-32">
          <h1 className="text-h1 text-text-primary">{title}</h1>
          {words ? (
            <p role="status" className="text-copy-14 text-text-primary">
              {words}
            </p>
          ) : null}
          <BusyNote busy={busy !== null} words={busy ?? ''} />
        </div>
        {children ? <div className="flex flex-wrap gap-16">{children}</div> : null}
      </div>
    </div>
  )
}

const HomeLink = () => (
  <SiteLink href="/" className={SMALL_SECONDARY_LINK}>
    <ButtonLabel>{COPY.backToHome}</ButtonLabel>
  </SiteLink>
)

/**
 * The order's confirmation (W90c; docs/url-map.md 11.1; Figma 02 Designs - Stage 1: Confirmation "Guest" 988:6076 and
 * 1031:9555, "Member with new membership" 988:6527 and 1177:19346), one Dark page in the site's own frame: "Order
 * confirmed", "Thank you, Bob. You're booked in.", the order number and where the confirmation went; a PurchaseCard for
 * everything the order bought, under "Your membership", "Your booking(s)" and "Your order"; the totals; Download receipt
 * and Get help with this order; the refunds note; with a session or an event, "Before you arrive" and "Find us at";
 * for a guest, "Save your details"; and Go to your account (signed in) and Back to home.
 *
 * Everything on it is the Worker's order read (lib/confirmation/order.ts): the page makes no sum. Who may read it: the
 * signed-in customer whose order it is, or anyone holding the order's link, whose token the page reads from the address
 * after `#`, takes off the address and sends only in a request's body (lib/confirmation/link.ts). The states Figma
 * doesn't draw (still being confirmed, not found, no link, no answer) are the page's own plain block.
 *
 * W92z2 (the W92z audit's N-closed-order-link): an order whose customer has since closed their account is read with no
 * email. Its page is the same, less where the confirmation went and "Save your details".
 */
export function Confirmation({ orderId, helpEmail, askPictures, ...seams }: ConfirmationProps) {
  const router = useRouter()
  const account = useAccount()
  const { state, retry } = useOrderRead(orderId, seams)
  const bagHolds = useStore(bagStore, (bag) => bag.items.length > 0)

  // W141 (the W140 report's noticed 1): a paid order can give a signed-in customer an account section they hadn't when
  // they signed in (Bookings and Orders, after a first purchase), and the frame learns "who am I" only once a visit and
  // at each sign-in. So who is signed in is asked again once the paid order is drawn: "Go to your account" then opens a
  // menu with them in it. The answer is the frame's own (SignInHost); nothing here waits for it.
  const { check } = account
  const signedIn = account.state.status === 'signed_in'
  const confirmed = state.status === 'confirmed'
  useEffect(() => {
    if (confirmed && signedIn) void check()
  }, [confirmed, signedIn, check])

  // Not paid, and the bag is as it was: back to the checkout, where the customer can pay again (W90b report, point 4).
  const backToCheckout = state.status === 'not_paid' && bagHolds
  useEffect(() => {
    if (backToCheckout) router.replace(CHECKOUT_ADDRESS, { transitionTypes: PAGE_TRANSITION_TYPES })
  }, [backToCheckout, router])

  if (state.status === 'loading' || backToCheckout) {
    return (
      <div data-theme="dark" data-confirmation="loading" className={PAGE}>
        <BusyNote busy words={COPY.loading} />
      </div>
    )
  }
  if (state.status === 'confirmed') return <Confirmed state={state} orderId={orderId} helpEmail={helpEmail} askPictures={askPictures} signedOut={account.state.status === 'signed_out'} />
  if (state.status === 'pending') return <Plain title={COPY.pendingTitle} words={state.message} busy={state.asking ? COPY.loading : null} />
  if (state.status === 'not_paid') {
    return (
      <Plain title={COPY.notPaidTitle} words={state.message}>
        <HomeLink />
      </Plain>
    )
  }
  if (state.status === 'fault') {
    return (
      <Plain title={COPY.pageTitle} words={COPY.fault}>
        <LinkButton onClick={retry}>{COPY.tryAgain}</LinkButton>
      </Plain>
    )
  }
  // Nothing to show without a login (or the right one): the words, and the way to log in. The page asks again by itself
  // once the sign-in changes.
  const words = state.status === 'log_in' ? state.message : state.status === 'no_link' ? COPY.noLink : (state.message ?? COPY.noLink)
  return (
    <Plain title={state.status === 'not_found' ? COPY.notFoundTitle : COPY.pageTitle} words={words}>
      {account.state.status === 'signed_in' ? null : (
        <SecondaryButton onClick={() => signIn()}>{COPY.logIn}</SecondaryButton>
      )}
      <HomeLink />
    </Plain>
  )
}

type ConfirmedState = Extract<OrderState, { status: 'confirmed' }>

function Confirmed({ state, orderId, helpEmail, askPictures, signedOut }: { state: ConfirmedState; orderId: string; helpEmail: string | null; askPictures: AskPictures; signedOut: boolean }) {
  const { order, orderNumber } = state.answer
  // W106: the purchase, once for an order this browser placed (lib/analytics/purchase.ts); W109: once to each service.
  useTrackOnce(orderId, (to) => reportPurchase(orderId, orderNumber, order, to))
  /** Read with the customer's own login: their account's buttons show. By a link, none does. */
  const own = state.by === 'login'
  const sections = confirmationSections(order, own)
  const totals = confirmationTotals(order)
  const points = beforeYouArrive(order)

  // The cards' pictures (and a product's colour), asked once the order is known. None, or no answer, is the plain box.
  const [pictures, setPictures] = useState<OrderPictures>(NO_PICTURES)
  const asked = JSON.stringify(pictureAsk(order))
  useEffect(() => {
    const ask = JSON.parse(asked) as ReturnType<typeof pictureAsk>
    // W90d4 (WQ183): a session's and a pass's are asked for too; an order with none of the four asks nothing.
    if (!asksForPictures(ask)) return
    let stopped = false
    askPictures(ask)
      .then((answer) => {
        if (!stopped) setPictures(answer)
      })
      .catch(() => undefined)
    return () => {
      stopped = true
    }
  }, [asked, askPictures])

  // Each card's picture (W90d4, WQ183: a session's and a pass's too), and a product's colour in its line ("Brown -
  // Medium - × 1"), once Sanity has given them (lib/confirmation/order.ts, `picturedCard`).
  const pictured = (card: PurchaseCardView) => picturedCard(card, pictures)

  return (
    <div data-theme="dark" data-confirmation="confirmed" className={PAGE}>
      <div className={MAIN}>
        <div className="flex w-full flex-col gap-32">
          <p className="flex items-center gap-8 text-text-primary">
            <Icon name="tick" />
            <span className="text-label-12">{COPY.confirmed}</span>
          </p>
          <h1 className="text-h1 text-text-primary">{hasVisit(order) ? COPY.bookedIn(order.customer.firstName) : COPY.thankYou(order.customer.firstName)}</h1>
          <div className="flex flex-col gap-8">
            <p className="text-label-12 text-text-primary">{COPY.orderLine(orderNumber)}</p>
            {/* W92z2: no address once the customer's account is closed (the Worker's read gives none): the line is left out. */}
            {order.customer.email ? <p className="text-copy-12 text-text-muted-primary">{COPY.sentTo(order.customer.email)}</p> : null}
          </div>

          {sections.map((section) => (
            <section key={section.key} aria-labelledby={`confirmation-${section.key}`} data-confirmation-section={section.key} className="flex flex-col gap-16">
              <SectionTitle id={`confirmation-${section.key}`}>{section.title}</SectionTitle>
              <div className="flex flex-col gap-8">
                {section.cards.map((one) => {
                  const { card, picture } = pictured(one)
                  const { calendar, account: into } = card
                  return (
                    <PurchaseCard
                      key={card.key}
                      card={card}
                      picture={picture}
                      actions={
                        calendar || into ? (
                          <>
                            {calendar ? <SecondaryButton onClick={() => saveCalendarFile(calendar)}>{COPY.addToCalendar}</SecondaryButton> : null}
                            {into ? (
                              <SiteLink href={into.href} className={SMALL_SECONDARY_LINK}>
                                <ButtonLabel>{into.label}</ButtonLabel>
                              </SiteLink>
                            ) : null}
                          </>
                        ) : null
                      }
                    />
                  )
                })}
              </div>
            </section>
          ))}

          {/* The rows 8px apart, and the total 12px under them (a list of terms holds its rows directly). */}
          <dl data-confirmation-totals="" className="flex flex-col gap-8">
            {totals.rows.map((row) => (
              <div key={row.key} className="flex items-start gap-8">
                <dt className="min-w-0 flex-1 text-copy-12 text-text-primary">{row.label}</dt>
                <dd className="shrink-0 text-copy-12 whitespace-nowrap text-text-muted-primary">{row.value}</dd>
              </div>
            ))}
            <div className="mt-4 flex items-start gap-8">
              <dt className="flex min-w-0 flex-1 flex-wrap gap-8">
                <span className="text-copy-14 text-text-primary">{totals.total.label}</span>
                {totals.total.note ? (
                  <>
                    {/* A space between the two, for a screen reader: side by side with only a gap, they are read as one word. */}{' '}
                    <span className="text-copy-14 text-text-muted-primary">{totals.total.note}</span>
                  </>
                ) : null}
              </dt>
              <dd className="shrink-0 text-copy-14 whitespace-nowrap text-text-primary">{totals.total.value}</dd>
            </div>
          </dl>

          <div className="flex flex-wrap gap-8">
            <SiteLink href={receiptAddress(orderId)} className={SMALL_SECONDARY_LINK}>
              <ButtonLabel>{COPY.downloadReceipt}</ButtonLabel>
            </SiteLink>
            {helpEmail ? (
              <SiteLink href={`mailto:${helpEmail}?subject=${encodeURIComponent(COPY.helpSubject(orderNumber))}`} className={SMALL_SECONDARY_LINK}>
                <ButtonLabel>{COPY.getHelp}</ButtonLabel>
              </SiteLink>
            ) : null}
          </div>

          <p className="text-copy-12 text-text-muted-primary">{COPY.refundsNote}</p>
        </div>

        {points ? (
          <div className="flex flex-col gap-32">
            <BeforeYouArrive points={points} />
            <FindUs />
          </div>
        ) : null}

        {/*
          A guest's page (read by its link, with nobody signed in on this browser). W92z2: never for an order whose
          customer has closed their account (no email on the read): there is no address to send a code to.
        */}
        {!own && signedOut && order.customer.email ? <SaveYourDetails email={order.customer.email} body={COPY.saveYourDetailsBody(order.customer.email)} /> : null}

        <div className="flex flex-wrap gap-16">
          {own ? (
            <SiteLink href={ACCOUNT_ADDRESS} className={SMALL_PRIMARY_BUTTON}>
              <ButtonLabel>{COPY.goToAccount}</ButtonLabel>
            </SiteLink>
          ) : null}
          <HomeLink />
        </div>
      </div>
    </div>
  )
}
