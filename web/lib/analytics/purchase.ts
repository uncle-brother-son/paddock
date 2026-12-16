import type { OrderView } from '@/contracts/order-view'

import { track } from './ga'
import { orderItems } from './items'

// W106: one `purchase` for each order, and no more. The page that places an order notes it here; its confirmation page
// sends the purchase once the Worker says the order is paid, and marks the note as sent. So a refresh sends nothing
// again, nor does coming back from the customer's bank, a second tab, or the same order opened later from its email (on
// this device or on another: it was never noted there).

/** Where the notes are kept in this browser: each order's id, and whether its purchase has been sent. */
export const PURCHASES_KEY = 'paddock-purchases'
/** As many as are worth keeping. */
const MOST = 20

type Note = [orderId: string, state: 'placed' | 'sent']

function notes(): Note[] {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(PURCHASES_KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter((one): one is Note => Array.isArray(one) && typeof one[0] === 'string' && (one[1] === 'placed' || one[1] === 'sent')) : []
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
 * Sends a paid order's purchase, if this browser placed it and hasn't sent it yet. Marked first, so it can't go twice.
 * Says whether it went.
 */
export function reportPurchase(orderId: string, order: OrderView): boolean {
  const now = notes()
  if (!now.some(([id, state]) => id === orderId && state === 'placed')) return false
  if (!keep(now.map(([id, state]): Note => (id === orderId ? [id, 'sent'] : [id, state])))) return false
  const sent = track('purchase', { transaction_id: orderId, ...orderItems(order) })
  // Not allowed to send it: it stays noted, for a visitor who allows it while the page is open.
  if (!sent) keep(now)
  return sent
}
