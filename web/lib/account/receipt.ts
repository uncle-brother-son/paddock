import { orderAddress } from './bookings'

// W92b: Download receipt on the account's order page opens the order's receipt (/checkout/confirmation/<order>/receipt,
// W90c, WQ134), whose "Back to your order" goes to the confirmation page ("Thank you, Bob. You're booked in."), the
// page of an order just placed. Opened from the account, it goes back to the account's order page instead: the account
// page marks this tab with the order's id as Download receipt is pressed. Nothing goes in an address (the receipt page
// reads nothing from one: lib/confirmation/confirmation.test.ts); the mark is this tab's only (sessionStorage) and goes
// when the tab closes. With no mark (opened from the confirmation, or from an email), the receipt is as it was.

const KEY = 'paddock.receipt.from-account'

/** Marks this tab: the receipt of `orderId` was opened from the account. Storage refused (private browsing) marks nothing. */
export function markReceiptFromAccount(orderId: string): void {
  try {
    window.sessionStorage.setItem(KEY, orderId)
  } catch {
    // Nothing kept: the receipt's Back goes to the confirmation page, as it always has.
  }
}

/** Where the receipt of `orderId` goes back to when the account opened it: the account's order page; null otherwise. */
export function receiptBackToAccount(orderId: string): string | null {
  try {
    return window.sessionStorage.getItem(KEY) === orderId ? orderAddress(orderId) : null
  } catch {
    return null
  }
}
