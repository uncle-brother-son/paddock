// Brief W106 (part 3): what Klaviyo is told of an order, for a customer who wants news and nobody else.
//
// Like W104's emails, an order is found by the run and not written by each press, so nothing that takes money knows of
// Klaviyo: a paid order placed since 054 was applied (at the website or the desk), at most 7 days ago, whose customer wants
// news, has an open account, and isn't one of the club's own tests (shared.ts says how those are told). One row each; its
// customer is asked about again as it goes, so a consent taken back in between stops it.
//
// The events, with Klaviyo's own names and shapes for the first two so its shop reports read them:
//  - `Placed Order`: the order's id, what it came to after the discount (postage left out, as Google's purchase has it), its
//    items;
//  - `Ordered Product`: one for each item;
//  - `Booked Session` and `Booked Event`: one for each booking the order made (not one it only added to), with the day and
//    the time in London, how many people, and whether it is private.
// The items are lib/analytics/items.ts's, so Klaviyo, Google and the order agree. Nobody's name, email, birthday or address
// is in an event, nor the order's number: only the profile it belongs to is named, by its email. Each event has an id of
// its own, so an order sent again after a failure adds nothing twice.
import 'server-only'
import type { OrderView } from '@/contracts'
import { orderItems } from '@/lib/analytics/items'
import type { AnalyticsItem } from '@/lib/analytics/events'
import type { Db } from '@/server/db'
import type { KlaviyoClient, KlaviyoEvent, KlaviyoRefusal } from '@/server/klaviyo/client'
import { readOrderView } from '@/server/rules/orders/order-view'
import { MADE_UP_ADDRESS } from './shared'

/** How long after it was placed an order may still be told, as well as how long one is tried. */
export const ORDER_DAYS = "interval '7 days'"
const AT_ONCE = 200

const TEST_ADDRESS = `(btrim(c.email) !~ '@' OR btrim(c.email) ~* $1::text OR EXISTS (
    SELECT 1 FROM staff s WHERE regexp_replace(lower(btrim(s.email)), '[+][^@]*@', '@') = regexp_replace(lower(btrim(c.email)), '[+][^@]*@', '@')))`
const QUEUE_SQL = `
INSERT INTO klaviyo_outbox (key, kind, order_id)
SELECT 'order:' || o.id, 'order', o.id
  FROM orders o
  JOIN customers c ON c.id = o.customer_id
 WHERE o.payment_status IN ('paid', 'partially_refunded')
   AND o.created_at >= (SELECT GREATEST(events_from, now() - ${ORDER_DAYS}) FROM klaviyo_settings WHERE id = true)
   AND c.marketing_consent AND c.closed_at IS NULL AND NOT ${TEST_ADDRESS}
   AND NOT EXISTS (SELECT 1 FROM klaviyo_outbox k WHERE k.order_id = o.id)
 ORDER BY o.created_at
 LIMIT ${AT_ONCE}
ON CONFLICT (key) DO NOTHING
RETURNING id`
const WHOSE_SQL = `
SELECT lower(btrim(c.email)) AS email, o.payment_status IN ('paid', 'partially_refunded') AS paid,
       (c.marketing_consent AND c.closed_at IS NULL) AS news, ${TEST_ADDRESS} AS test
  FROM orders o
  JOIN customers c ON c.id = o.customer_id
 WHERE o.id = $2::uuid`

/** Owes Klaviyo every order it should be told of and hasn't been. Answers how many. */
export const queueOrders = async (db: Db): Promise<number> => (await db.query(QUEUE_SQL, [MADE_UP_ADDRESS])).length

const CATEGORY: Readonly<Record<AnalyticsItem['item_category'], string>> = {
  session: 'Session',
  private_hire: 'Private hire',
  event: 'Event',
  membership: 'Membership',
  pass: 'Session pass',
  gift_card: 'Gift card',
  shop: 'Shop',
  add_on: 'Add-on',
}
const pence = (amount: number): number => Math.round(amount * 100) / 100

/** "2026-11-12T08:00:00+00:00", London's own time, as its day and its time. */
const when = (startsAt: string) => ({ Date: startsAt.slice(0, 10), Time: startsAt.slice(11, 16), StartsAt: startsAt })

/** The order's events, in the order they are sent. */
export function orderEvents(orderId: string, order: OrderView, email: string): KlaviyoEvent[] {
  const { items, value } = orderItems(order)
  const time = order.placedAt
  const sold = items.map((item) => ({
    ProductID: item.item_id,
    ProductName: item.item_name,
    ...(item.item_variant ? { Variant: item.item_variant } : {}),
    Quantity: item.quantity ?? 1,
    ItemPrice: item.price ?? 0,
    RowTotal: pence((item.price ?? 0) * (item.quantity ?? 1)),
    Categories: [CATEGORY[item.item_category]],
  }))
  const discount = Number(order.totals.discount)
  return [
    {
      name: 'Placed Order',
      email,
      time,
      uniqueId: orderId,
      value,
      properties: {
        OrderId: orderId,
        Categories: [...new Set(sold.flatMap((item) => item.Categories))],
        ItemNames: sold.map((item) => item.ProductName),
        ...(discount > 0 ? { DiscountValue: discount } : {}),
        Items: sold,
      },
    },
    ...sold.map((item, at) => ({ name: 'Ordered Product', email, time, uniqueId: `${orderId}:${at + 1}`, value: item.RowTotal, properties: { OrderId: orderId, ...item } })),
    ...order.bookings
      .filter((booking) => (booking.seats.length > 0 || booking.hirePrice !== null) && booking.status !== 'cancelled')
      .map((booking) => ({
        name: 'Booked Session',
        email,
        time,
        uniqueId: booking.bookingId,
        properties: { Session: booking.name, ...when(booking.startsAt), Minutes: booking.minutes, PartySize: booking.people, Type: booking.type === 'private' ? 'Private' : 'Public' },
      })),
    ...order.events
      .filter((event) => event.status !== 'cancelled')
      .map((event) => ({
        name: 'Booked Event',
        email,
        time,
        uniqueId: event.eventBookingId,
        properties: { Event: event.name, ...(event.startsAt ? when(event.startsAt) : {}), PartySize: event.places, Type: 'Public' },
      })),
  ]
}

/** Sends one order's events. `skip`: nothing is owed for it any more. */
export async function sendOrder(db: Db, client: KlaviyoClient, orderId: string): Promise<{ sent: true } | { skip: string } | KlaviyoRefusal> {
  const [whose] = await db.query<{ email: string; paid: boolean; news: boolean; test: boolean }>(WHOSE_SQL, [MADE_UP_ADDRESS, orderId])
  if (!whose?.news) return { skip: 'no_consent' }
  if (!whose.paid) return { skip: 'not_paid' }
  if (whose.test) return { skip: 'test_address' }
  const { order } = await readOrderView(db, orderId, { guestWithToken: true })
  if (!order) return { skip: 'not_paid' }
  for (const event of orderEvents(orderId, order, whose.email)) {
    const answer = await client.event(event)
    if (!answer.ok) return answer
  }
  return { sent: true }
}
