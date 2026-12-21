/**
 * Zod schemas for every /api/v1 endpoint's input and output, with inferred types. Shared with the
 * website front end, so nothing here may import from server/. `npm run export:contracts` writes
 * every type exported from this file to the staff app (see scripts/export-contracts.mjs).
 */
export * from './errors'
export * from './envelope'
export * from './staff'
export * from './customer'
export * from './quotes'
export * from './orders'
export * from './terminal'
export * from './reconcile'
export * from './bookings'
export * from './refunds'
export * from './events'
export * from './customer-cancels'
export * from './account'
export * from './money-owed'
export * from './payment-retry'
// W48: step G's admin contracts, last, so the staff app's generated types keep the order of every earlier union.
export * from './admin'
// W55 + W56: the catalogue's routes' own inputs and answers, after admin's, so every earlier union keeps its order.
export * from './catalog-admin'
// W57: membership plans' and settings' routes' own inputs and answers, last, for the same reason.
export * from './plans-admin'
// W72a: the product categories read's answer, last, for the same reason.
export * from './catalog-categories'
// W74a: the website's shop, last, for the same reason.
export * from './shop'
// W85a: the website's sign-in (link, create, who am I), last, for the same reason.
export * from './sign-in'
// W86e: the website's bag quote, last, for the same reason.
export * from './bag'
// W89b: the checkout's customer details, last, for the same reason.
export * from './checkout'
// W89c: the website's order, settle and email check, last, for the same reason.
export * from './website-order'
// W89e: the order read (the confirmation page) and a guest's waiver page, last, for the same reason.
export * from './order-view'
// W90d5: staff's Send waiver email, last, for the same reason.
export * from './waiver-email'
// W91a: the staff Orders page's order detail (every line, the payments in parts, delivery), last, for the same reason.
export * from './order-detail'
// W92a: the customer account's own reads (bookings, event bookings), last, for the same reason. The later W92 slices
// add theirs to this one file, so this line is the account's only change here.
export * from './customer-account'
// W92k: a customer's browser payment for a booking change (the payment to confirm, and its finish), last, for the same
// reason.
export * from './booking-payments'
// W92lmn: the customer's own booking changes (add-ons, a guest), last, for the same reason.
export * from './booking-changes'
// W92o: the customer's Close my account and Download my data, last, for the same reason.
export * from './account-close'
// W94a: the customer's membership payments and their receipts (WQ255), last, for the same reason.
export * from './membership-payments'
// W92p: a guest's "Don't send me reminders" (WQ261), last, for the same reason.
export * from './reminders'
// W102: a message sent with the Contact page's form, last, for the same reason.
export * from './contact'
// W104: Ready to collect on an order, and the club's new booking emails on or off, last, for the same reason.
export * from './club-emails'
// W106: the footer's newsletter sign-up, last, for the same reason.
export * from './newsletter'
// W96: a member's change of plan, last, for the same reason.
export * from './plan-change'
// W131: the card reader driven by the Worker (the list, start, status, cancel), last, for the same reason.
export * from './card-reader'
// W147: a weekly slot's or a session's label, set by staff, last, for the same reason.
export * from './session-labels'
