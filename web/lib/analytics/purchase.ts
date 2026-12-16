import type { OrderView } from '@/contracts/order-view'

import { SERVICES, track, type Service } from './ga'
import { orderItems } from './items'

// W106: one `purchase` for each order, and no more. The page that places an order notes it here; its confirmation page
// sends the purchase once the Worker says the order is paid, and marks the note as sent. So a refresh sends nothing
// again, nor does coming back from the customer's bank, a second tab, or the same order opened later from its email (on
// this device or on another: it was never noted there). W109: once to each service, as the visitor may have allowed only
// one, or the second later: the note says which have had it.

/** Where the notes are kept in this browser: each order's id, and whether its purchase has been sent. */
export const PURCHASES_KEY = 'paddock-purchases'
/** As many as are worth keeping. */
const MOST = 20

/** Not sent yet; sent to that one alone; `sent`: to both (and every one sent before there was a Meta Pixel). */
const STATES = ['placed', ...SERVICES, 'sent'] as const
type State = (typeof STATES)[number]
type Note = [orderId: string, state: State]

function notes(): Note[] {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(PURCHASES_KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter((one): one is Note => Array.isArray(one) && typeof one[0] === 'string' && STATES.some((state) => state === one[1])) : []
  } catch {
    return []
  }
}

function keep(next: Note[]): boolean {
  try {
    window.localStorage.setItem(PURCHASES_KEY, JSON.stringify(next.slice(-MOST)))
    return true
  } catch {
    return false
  }
}

/** An order this browser has just placed (or is still settling): noted once, and never put back once it is sent. */
export function noteOrder(orderId: string): void {
  const now = notes()
  if (!now.some(([id]) => id === orderId)) keep([...now, [orderId, 'placed']])
}

/**
 * Sends a paid order's purchase to `to`, if this browser placed it and hasn't sent it there yet. Marked first, so it
 * can't go twice. Says whether it went. The order's number goes to Meta alone, as the event's own id.
 */
export function reportPurchase(orderId: string, orderNumber: string, order: OrderView, to: Service): boolean {
  const now = notes()
  const state = now.find(([id]) => id === orderId)?.[1]
  if (state === undefined || state === 'sent' || state === to) return false
  const next: State = state === 'placed' ? to : 'sent'
  if (!keep(now.map(([id, was]): Note => [id, id === orderId ? next : was]))) return false
  const sent = track('purchase', { transaction_id: orderId, ...orderItems(order) }, to, orderNumber)
  // Not allowed to send it: it stays noted, for a visitor who allows it while the page is open.
  if (!sent) keep(now)
  return sent
}
