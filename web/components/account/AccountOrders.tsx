'use client'

import { useRef } from 'react'

import { OrderCard } from '@/components/components/cards/OrderCard'
import { DetailRow } from '@/components/components/cards/DetailRow'
import { PurchaseCard } from '@/components/components/cards/PurchaseCard'
import { EmptyState } from '@/components/components/feedback/EmptyState'
import { ToastHost, useToast } from '@/components/components/feedback/Toast'
import { BackLink } from '@/components/ui/navigation/BackLink'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { orderCard, orderPage } from '@/lib/account/orders'
import { markReceiptFromAccount } from '@/lib/account/receipt'
import { SECTION_PAGES } from '@/lib/account/sections'
import { ACCOUNT_ORDERS_COPY as COPY, ACCOUNT_DETAILS_COPY as DETAILS_COPY } from '@/lib/account/words'
import { ACCOUNT_WRITES, type AccountWrites } from '@/lib/account/writes'
import { pictureAsk, picturedCard } from '@/lib/confirmation/order'
import type { AskPictures } from '@/lib/confirmation/pictures'
import { CONFIRMATION_COPY } from '@/lib/confirmation/words'

import { AddToCalendar, Fault, HeadingKeepsFocus, Loading, PressLink, SecondaryLink } from './account-parts'
import { failedToast, useAccountPress } from './useAccountPress'
import { useAccountRead, useCardPictures } from './useAccountRead'

type ReadProps = {
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
}

/**
 * The account's Orders (W92b; Figma Orders 1061:7629, on a phone 1090:18914), inside AccountShell, a column 32px apart:
 * the PageIntro ("Orders (4)" in Label 12, 16px on "Everything you've bought online or at The Paddock." in Copy 12
 * Text/Muted Primary), then the OrderList, an OrderCard for each order, 8px apart, newest first: every order of the
 * customer's that was paid, online and at the Paddock, refunded since or not. One still being paid, or whose payment
 * failed, is listed nowhere (WQ103: the Worker's read). Not drawn: no orders yet (an EmptyState), and the read's states.
 */
export function AccountOrders({ token, ask = ACCOUNT_ASKS.orders }: ReadProps & { ask?: AccountAsks['orders'] }) {
  const { state, retry } = useAccountRead(ask, 'orders', token)
  const cards = state.status === 'answer' ? state.answer.orders.map(orderCard) : null
  return (
    <div data-account-list="orders" className="flex flex-col items-start gap-32">
      <div data-page-intro="" className="flex w-full flex-col gap-16">
        <h1 className="text-label-12 text-text-primary">{cards ? COPY.ordersHeading(cards.length) : COPY.ordersTitle}</h1>
        <p className="text-copy-12 text-text-muted-primary">{COPY.ordersIntro}</p>
      </div>

      {state.status === 'loading' ? <Loading words={COPY.loadingOrders} /> : null}
      {/* The list is never "not found": a read with no answer to draw is a fault. */}
      {state.status === 'fault' || state.status === 'not_found' ? <Fault onRetry={retry} /> : null}

      {cards && cards.length > 0 ? (
        <ul data-order-list="" className="flex w-full flex-col gap-8">
          {cards.map((card) => (
            <li key={card.key}>
              <OrderCard card={card} action={<SecondaryLink href={card.href}>{COPY.viewOrder}</SecondaryLink>} />
            </li>
          ))}
        </ul>
      ) : null}
      {cards && cards.length === 0 ? <EmptyState title={COPY.noOrders} body={COPY.ordersShowHere} /> : null}
    </div>
  )
}

/**
 * One of the account's orders (W92b; Figma Order detail 1061:7769, on a phone 1110:12333), by its id from the address,
 * inside AccountShell, a column 32px apart:
 * - the BackLink "Back to orders";
 * - the PageIntro: "Order number: PAD-10482" in Label 12, 16px on the day it was placed and where;
 * - the OrderList: the confirmation's PurchaseCards (Summary=no; W90c), 8px apart, as the order stands now
 *   (lib/confirmation/order.ts, `forAccount`), each with Add to calendar while it is to come and its button into the
 *   account;
 * - the totals: the confirmation's rows as DetailRows, 8px apart, and 12px under them "Total paid (Visa •••• 1234)"
 *   (not drawn: and 12px under that, that it has since been refunded, in whole or in part);
 * - Download receipt (the order's receipt page, W90c, WQ134) and Get help with this order (L-A18: an email to the club
 *   about the order, as the confirmation's; not drawn while the club's reply address isn't set);
 * - the note on refunds, Copy 12 Text/Muted Primary.
 * W92e (G5): Resend gift card (Link 12, drawn on the desktop frame only: built as drawn, on a phone too) on a digital
 * gift card the Worker says can be sent again, 16px under where it went; a press sends it again to the same address
 * (L-A10: 3 in a day), "Gift card sent to Sam" in a toast (the lead's words), or the Worker's words for a refusal.
 * The states Figma doesn't draw (being read, not found, no answer) keep the BackLink, with a heading for a screen
 * reader. An order still being paid, or whose payment failed, is shown in the Worker's own words, as one that isn't
 * the customer's. W92e4: once read, the PageIntro's heading takes the focus from that one if it had it
 * (HeadingKeepsFocus).
 */
export function AccountOrder({
  orderId,
  helpEmail,
  askPictures,
  token,
  ask = ACCOUNT_ASKS.order,
  writes = ACCOUNT_WRITES,
}: ReadProps & {
  orderId: string
  /** Get help's address (lib/confirmation/help.ts): the club's reply address, or null. */
  helpEmail: string | null
  /** How the cards' pictures are asked for once the order is read (app/checkout/confirmation/actions.ts). */
  askPictures: AskPictures
  ask?: AccountAsks['order']
  /** W92e: Resend gift card's press; a story gives its own. */
  writes?: AccountWrites
}) {
  const { state, retry } = useAccountRead((login) => ask(login, orderId), `order:${orderId}`, token)
  const answer = state.status === 'answer' ? state.answer : null
  const order = answer?.status === 'confirmed' ? answer.order : null
  const view = answer && order ? orderPage(orderId, answer.orderNumber, order) : null
  const pictures = useCardPictures(order ? pictureAsk(order) : null, askPictures)
  const notFound = state.status === 'not_found' ? (state.message ?? COPY.orderNotFound) : answer && !order ? (answer.message ?? COPY.orderNotFound) : null
  const { toast, show, close } = useToast()
  const press = useAccountPress(token)
  const resendGiftCard = async (giftCardId: string, sentTo: string) => {
    const name = `gift-card:${giftCardId}`
    const result = await press.send(name, name, (login, key) => writes.giftCard(login, key, orderId, giftCardId))
    if (result === null) return
    show(result.kind === 'done' ? { tone: 'success', words: DETAILS_COPY.giftCardSentTo(sentTo) } : failedToast(result, DETAILS_COPY.couldNotSend))
  }

  const page = useRef<HTMLDivElement>(null)

  return (
    <div ref={page} data-account-order={view ? 'answer' : state.status} className="flex flex-col items-start gap-32">
      <HeadingKeepsFocus page={page} />
      <BackLink href={SECTION_PAGES.orders.path}>{COPY.backToOrders}</BackLink>
      {view ? (
        <>
          <div data-page-intro="" className="flex w-full flex-col gap-16">
            <h1 className="text-label-12 text-text-primary">{view.heading}</h1>
            <p className="text-copy-12 text-text-muted-primary">{view.placed}</p>
          </div>

          <ul data-order-cards="" className="flex w-full flex-col gap-8">
            {view.cards.map((one) => {
              const { card, picture } = picturedCard(one, pictures)
              const { calendar, account } = card
              const resend = view.giftCardResends[card.key] ?? null
              return (
                <li key={card.key}>
                  <PurchaseCard
                    titleAs="h2"
                    card={card}
                    picture={picture}
                    actions={
                      calendar || account || resend ? (
                        <>
                          {calendar ? <AddToCalendar facts={calendar} /> : null}
                          {account ? <SecondaryLink href={account.href}>{account.label}</SecondaryLink> : null}
                          {resend ? (
                            <PressLink
                              onPress={() => void resendGiftCard(resend.giftCardId, resend.sentTo)}
                              busy={press.busy === `gift-card:${resend.giftCardId}`}
                              unavailable={press.othersBusy(`gift-card:${resend.giftCardId}`)}
                              busyWords={DETAILS_COPY.sendingEmail}
                            >
                              {DETAILS_COPY.resendGiftCard}
                            </PressLink>
                          ) : null}
                        </>
                      ) : null
                    }
                  />
                </li>
              )
            })}
          </ul>

          <div data-order-totals="" className="flex w-full flex-col gap-12">
            <ul className="flex w-full flex-col gap-8">
              {view.totals.rows.map((row) => (
                <DetailRow key={row.key} label={row.label} status={null} value={row.value} />
              ))}
            </ul>
            <p data-order-total="" className="flex w-full items-start gap-8">
              <span className="text-copy-14 text-text-primary">{view.totals.total.label}</span>
              {/* A space between the two, for a screen reader: side by side with only a gap, they are read as one word. */}{' '}
              <span className="min-w-0 flex-1 text-copy-14 text-text-muted-primary">{view.totals.total.note}</span>
              <span className="shrink-0 text-copy-14 whitespace-nowrap text-text-primary">{view.totals.total.value}</span>
            </p>
            {/* Not drawn: refunded since, in whole or in part (the receipt's words). */}
            {view.refundNote ? <p className="text-copy-12 text-text-muted-primary">{view.refundNote}</p> : null}
          </div>

          <div data-order-actions="" className="flex flex-wrap gap-8">
            <SecondaryLink href={view.receipt} onPress={() => markReceiptFromAccount(orderId)}>
              {CONFIRMATION_COPY.downloadReceipt}
            </SecondaryLink>
            {helpEmail ? <SecondaryLink href={`mailto:${helpEmail}?subject=${encodeURIComponent(view.helpSubject)}`}>{CONFIRMATION_COPY.getHelp}</SecondaryLink> : null}
          </div>

          <p className="text-copy-12 text-text-muted-primary">{CONFIRMATION_COPY.refundsNote}</p>
          <ToastHost toast={toast} onClose={close} />
        </>
      ) : (
        <div className="flex flex-col items-start gap-16">
          <h1 className="sr-only">{COPY.order}</h1>
          {state.status === 'loading' ? <Loading words={COPY.loadingOrder} /> : null}
          {notFound ? (
            <p role="status" className="text-copy-14 text-text-primary">
              {notFound}
            </p>
          ) : null}
          {state.status === 'fault' ? <Fault onRetry={retry} /> : null}
        </div>
      )}
    </div>
  )
}
