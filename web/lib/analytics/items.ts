import type { OrderView } from '@/contracts/order-view'
import type { ChosenSession } from '@/lib/book/book'
import type { EventCardView } from '@/lib/events/event'
import type { BagItem } from '@/lib/shop/bag'
import type { BagQuote } from '@/lib/shop/bag-quote'
import type { ShopCard } from '@/lib/shop/cards'

import { JOURNEYS, type AnalyticsItem, type Journey } from './events'
import { journeyOfAddress } from './page'

// W106: what the visitor is looking at, adding, or has bought, as GA4's ecommerce items. Every price is one the Worker
// gave (a card's, the bag quote's, the order's): it is only read out of its words here, never worked out for a charge.

/** A price as a number: "£1,308.50" and "1308.50" are 1308.5; nothing it can read is undefined. */
export function amountIn(money: string | null | undefined): number | undefined {
  const found = /\d[\d,]*(?:\.\d+)?/.exec(money ?? '')
  return found ? Number(found[0].replace(/,/g, '')) : undefined
}

/** Two decimals, as money is kept. */
const pence = (amount: number): number => Math.round(amount * 100) / 100

const LEVELS = { core: 'Core', allAccess: 'All-Access' } as const

type Told = { id: string; name: string; price?: string | null | undefined; quantity?: number; variant?: string | null | undefined }

/** The gift card is one thing to buy, under one id and name from its card to its order (which keeps neither of them). */
const GIFT_CARD = { item_id: 'gift-card', item_name: 'Gift Card' }

/** An item of one kind from what a card, a page or a line knows of it. */
export function itemOf(kind: AnalyticsItem['item_category'], { id, name, price, quantity, variant }: Told): AnalyticsItem {
  const amount = amountIn(price)
  return {
    ...(kind === 'gift_card' ? GIFT_CARD : { item_id: id, item_name: name }),
    item_category: kind,
    ...(variant ? { item_variant: variant } : {}),
    ...(amount === undefined ? {} : { price: amount }),
    ...(quantity === undefined ? {} : { quantity }),
  }
}

/** A card of a list, as components/analytics/ListSeen.tsx takes it: the item, and where its link goes (none when it isn't one). */
export type ListedCard = { item: AnalyticsItem; href?: string }

export const productCardItem = (card: Pick<ShopCard, 'id' | 'name' | 'price' | 'href'>): ListedCard => ({
  item: itemOf(journeyOfAddress(card.href) === 'gift_card' ? 'gift_card' : 'shop', { id: card.id, name: card.name, price: card.price.now }),
  href: card.href,
})
export const eventCardItem = (card: Pick<EventCardView, 'id' | 'name' | 'price' | 'href'>): ListedCard => ({ item: itemOf('event', { id: card.id, name: card.name, price: card.price }), href: card.href })

/** A membership card's or a pass card's level as an item: "Core - Foal", as the bag names it, with how it is billed. */
export const planItem = (kind: 'membership' | 'pass', card: { name: string }, offer: { id: string; level: keyof typeof LEVELS; price: string }, billing?: 'monthly' | 'yearly'): AnalyticsItem =>
  itemOf(kind, { id: offer.id, name: `${LEVELS[offer.level]} - ${card.name}`, price: offer.price, quantity: 1, variant: billing })

/** What a list of items comes to. */
export const valueOf = (items: readonly AnalyticsItem[]): number => pence(items.reduce((sum, item) => sum + (item.price ?? 0) * (item.quantity ?? 1), 0))

/** The journey a set of items belongs to: its first item's (a bag of several kinds is the first one's). */
export function journeyOf(items: readonly AnalyticsItem[]): Journey {
  const first = items[0]?.item_category
  return JOURNEYS.find((one) => one === first) ?? 'other'
}

/** Items with what GA4 asks beside them: the currency and their value together. */
export const withValue = (items: AnalyticsItem[], value: number = valueOf(items)) => ({ currency: 'GBP' as const, value, items, journey: journeyOf(items) })

/** A session's type has no Sanity document on a line kept from before W90d4: its name stands for it. */
const sessionId = (id: string | null | undefined, name: string): string => id ?? name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')

const bookingKind = (view: 'public' | 'private' | null | undefined): 'session' | 'private_hire' => (view === 'private' ? 'private_hire' : 'session')

/** A booking's people: a private hire is one item at its whole price, a public session one for each person. */
function bookingItem(kind: 'session' | 'private_hire', told: { id: string; name: string; band: string | null | undefined; people: number; total: string | null | undefined }): AnalyticsItem {
  const total = amountIn(told.total)
  const each = kind === 'private_hire' || total === undefined ? total : pence(total / Math.max(1, told.people))
  return {
    item_id: told.id,
    item_name: told.name,
    item_category: kind,
    ...(told.band ? { item_variant: told.band } : {}),
    ...(each === undefined ? {} : { price: each }),
    quantity: kind === 'private_hire' ? 1 : told.people,
  }
}

/** The booking panel's choice as items: the session, then each add-on. */
export function bookingItems(chosen: ChosenSession, addOns: readonly { id: string; name: string; price: string; quantity: number }[]): AnalyticsItem[] {
  const { session, view, people, total } = chosen
  return [
    bookingItem(bookingKind(view), { id: sessionId(session.sanityServiceTypeId, session.service), name: session.service, band: session.band, people, total }),
    ...addOns.map((addOn) => itemOf('add_on', addOn)),
  ]
}

/** A bag line as items, priced by the Worker's quote when it has answered for it; none for a line the quote leaves out. */
export function lineItems(item: BagItem, quote: BagQuote | null): AnalyticsItem[] {
  const { name } = item.show
  switch (item.kind) {
    case 'booking': {
      const answer = quote?.bookings.find((one) => one.lineId === item.lineId)
      if (answer?.leftOut) return []
      const session = item.show.session
      const kind = bookingKind(answer?.bookingType ?? session?.view)
      return [
        bookingItem(kind, { id: sessionId(session?.session.sanityServiceTypeId, name), name, band: answer?.band ?? session?.session.band, people: item.people, total: answer?.price }),
        ...(answer?.addOns ?? []).map((addOn) => itemOf('add_on', { id: addOn.addOn, name: addOn.name ?? 'Add-on', price: each(addOn.charged, addOn.quantity), quantity: addOn.quantity })),
      ]
    }
    case 'event': {
      const answer = quote?.events.find((one) => one.lineId === item.lineId)
      return answer?.leftOut ? [] : [itemOf('event', { id: item.event, name, price: answer ? each(answer.price, item.places) : null, quantity: item.places })]
    }
    case 'product': {
      const answer = quote?.products.find((one) => one.lineId === item.lineId)
      return answer?.leftOut ? [] : [itemOf('shop', { id: item.product, name, price: answer?.unitPrice, quantity: answer?.quantity ?? item.quantity, variant: item.size })]
    }
    case 'gift_card':
      return quote?.giftCards.find((one) => one.lineId === item.lineId)?.leftOut ? [] : [itemOf('gift_card', { id: item.giftCard, name, price: item.amount, quantity: 1, variant: item.format })]
    case 'membership':
      return quote?.membership?.leftOut ? [] : [itemOf('membership', { id: item.membershipPlan, name, price: quote?.membership?.price, quantity: 1, variant: item.billing })]
    case 'session_pass':
      return quote?.sessionPass?.leftOut ? [] : [itemOf('pass', { id: item.sessionPass, name, price: quote?.sessionPass?.price, quantity: 1 })]
  }
}

/** What one of a line costs, from the line's own total. */
const each = (total: string, quantity: number): string => String(pence((amountIn(total) ?? 0) / Math.max(1, quantity)))

/** The whole bag as items, with the Worker's total for it. */
export function bagItems(items: readonly BagItem[], quote: BagQuote) {
  return withValue(
    items.flatMap((item) => lineItems(item, quote)),
    amountIn(quote.totals.total) ?? 0,
  )
}

/**
 * An order as a purchase: what it sold, with the discount taken off and postage apart (GA4 wants it apart). Its value is
 * what was bought, however it was paid: a gift card spent or store credit used takes nothing off.
 */
export function orderItems(order: OrderView) {
  const items: AnalyticsItem[] = [
    ...order.bookings.flatMap((booking): AnalyticsItem[] => {
      const addOns = booking.addons.map((addOn) => itemOf('add_on', { id: addOn.sanityAddonId ?? sessionId(null, addOn.name), name: addOn.name, price: each(addOn.price, addOn.quantity), quantity: addOn.quantity }))
      // An order that only put add-ons on a booking another order made sold no session.
      if (booking.seats.length === 0 && booking.hirePrice === null && booking.paidTowards === null) return addOns
      // A place a credit paid for brought nothing in with this order.
      const seats = booking.seats.map((seat) => (seat.paidBy === 'membership_credit' || seat.paidBy === 'session_pass_credit' ? 0 : (amountIn(seat.price) ?? 0)))
      const total = booking.hirePrice ?? booking.paidTowards ?? String(pence(seats.reduce((sum, price) => sum + price, 0)))
      const kind = bookingKind(booking.type)
      return [
        bookingItem(kind, { id: sessionId(booking.sanityServiceTypeId, booking.name), name: booking.name, band: booking.band, people: booking.people, total }),
        ...addOns,
      ]
    }),
    ...order.events.map((event) => {
      const total = event.attendees.reduce((sum, place) => sum + (amountIn(place.price) ?? 0), 0)
      return itemOf('event', { id: event.sanityEventId ?? sessionId(null, event.name), name: event.name, price: String(pence(total / Math.max(1, event.places))), quantity: event.places })
    }),
    ...order.memberships.map((plan) => itemOf('membership', { id: plan.sanityPlanId ?? sessionId(null, plan.name), name: plan.name, price: plan.price, quantity: 1, variant: plan.billing })),
    ...order.passes.map((pass) => itemOf('pass', { id: pass.sanityPassTypeId ?? sessionId(null, pass.name), name: pass.name, price: pass.price, quantity: 1 })),
    ...order.giftCards.map((card) => itemOf('gift_card', { id: 'gift-card', name: 'Gift Card', price: card.amount, quantity: 1, variant: card.format })),
    ...order.products.map((product) => itemOf('shop', { id: product.sanityProductId ?? sessionId(null, product.name), name: product.name, price: each(product.price, product.quantity), quantity: product.quantity, variant: product.size })),
    ...order.standaloneAddOns.map((addOn) => itemOf('add_on', { id: addOn.sanityAddonId ?? sessionId(null, addOn.name), name: addOn.name, price: each(addOn.price, addOn.quantity), quantity: addOn.quantity })),
  ]
  return { ...withValue(items, pence((amountIn(order.totals.subtotal) ?? 0) - (amountIn(order.totals.discount) ?? 0))), shipping: amountIn(order.totals.postage?.amount) ?? 0 }
}
