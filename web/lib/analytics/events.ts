// Brief W106, part 2: every event the site sends Google Analytics, and everything each one may carry. An event or a
// parameter that isn't in this file can't be sent (`cleanEvent`). Never a name, an email address, a phone number or an
// order number: prices, item names and choices only. What each means: docs/analytics.md. W109: the Meta Pixel's events
// are made from these, cleaned the same way (./meta.ts); an order's number goes to Meta with its purchase, never here.

/** What the visitor is doing. `other`: nothing of these (the About page, the blog). */
export const JOURNEYS = ['session', 'private_hire', 'event', 'membership', 'pass', 'gift_card', 'shop', 'other'] as const
export type Journey = (typeof JOURNEYS)[number]

/** An item as GA4's ecommerce reports take it. */
export type AnalyticsItem = {
  /** Its Sanity document's id (a session's: its session type's). */
  item_id: string
  item_name: string
  item_category: Exclude<Journey, 'other'> | 'add_on'
  /** The size, the level, how a gift card is sent. */
  item_variant?: string
  /** For one, in pounds. */
  price?: number
  quantity?: number
  item_list_name?: string
  /** Its place in the list, 1 first. */
  index?: number
}

type Money = { currency: 'GBP'; value: number }
type Items = { items: AnalyticsItem[] }
export type PaymentType = 'card' | 'saved_card' | 'apple_pay' | 'google_pay'

/** Each event's own parameters. Every one carries `journey` too, and the page's address (`page_location`, lib/analytics/page.ts). */
export type AnalyticsEvents = {
  page_view: { page_title: string }
  cta_click: { cta_text: string; cta_destination: string; module: string; page: string; position: number }
  // The booking panel.
  book_open: { opened_from: string }
  book_view_chosen: { view: 'public' | 'private' }
  book_day_chosen: { weekday: string; days_ahead: number }
  book_session_chosen: { view: 'public' | 'private'; session_name: string; session_time: string; minutes: number; band: string }
  book_party_set: { party_size: number; add_ons: number }
  // Products, events, gift cards, memberships and passes.
  view_item_list: { item_list_name: string } & Items
  select_item: { item_list_name: string } & Items
  view_item: Money & Items
  item_option_chosen: { item_id: string; item_name: string; option: 'size' | 'amount' | 'format' | 'plan' | 'billing'; choice: string }
  add_to_cart: Money & Items
  // The bag.
  view_cart: Money & Items
  remove_from_cart: Money & Items
  // The checkout.
  begin_checkout: Money & Items
  checkout_contact_done: { contact: 'signed_in' | 'account_made' | 'guest' }
  add_shipping_info: Money & Items & { shipping_tier: 'standard' | 'express' }
  checkout_guests_done: { guests: number }
  membership_offer_shown: Record<never, never>
  membership_offer_taken: Items
  add_payment_info: Money & Items & { payment_type: PaymentType }
  pay_pressed: Money & { payment_type: PaymentType | 'none' }
  purchase: Money & Items & { transaction_id: string; shipping: number }
  payment_failed: { reason: string }
  // Asking and signing up.
  sign_up: { method: 'newsletter' }
  generate_lead: { subject: string }
  /** W109: a new website account (the Meta Pixel's CompleteRegistration). */
  account_created: Record<never, never>
}

export type EventName = keyof AnalyticsEvents

/** What may be sent with each event: the names above, as the code can read them. */
export const EVENT_PARAMS: { readonly [Name in EventName]: readonly (keyof AnalyticsEvents[Name] & string)[] } = {
  page_view: ['page_title'],
  cta_click: ['cta_text', 'cta_destination', 'module', 'page', 'position'],
  book_open: ['opened_from'],
  book_view_chosen: ['view'],
  book_day_chosen: ['weekday', 'days_ahead'],
  book_session_chosen: ['view', 'session_name', 'session_time', 'minutes', 'band'],
  book_party_set: ['party_size', 'add_ons'],
  view_item_list: ['item_list_name', 'items'],
  select_item: ['item_list_name', 'items'],
  view_item: ['currency', 'value', 'items'],
  item_option_chosen: ['item_id', 'item_name', 'option', 'choice'],
  add_to_cart: ['currency', 'value', 'items'],
  view_cart: ['currency', 'value', 'items'],
  remove_from_cart: ['currency', 'value', 'items'],
  begin_checkout: ['currency', 'value', 'items'],
  checkout_contact_done: ['contact'],
  add_shipping_info: ['currency', 'value', 'items', 'shipping_tier'],
  checkout_guests_done: ['guests'],
  membership_offer_shown: [],
  membership_offer_taken: ['items'],
  add_payment_info: ['currency', 'value', 'items', 'payment_type'],
  pay_pressed: ['currency', 'value', 'payment_type'],
  purchase: ['currency', 'value', 'items', 'transaction_id', 'shipping'],
  payment_failed: ['reason'],
  sign_up: ['method'],
  generate_lead: ['subject'],
  account_created: [],
}

const ITEM_PARAMS: readonly (keyof AnalyticsItem)[] = ['item_id', 'item_name', 'item_category', 'item_variant', 'price', 'quantity', 'item_list_name', 'index']

/** The most items one event takes: GA4 refuses an event that is too long. */
export const MOST_ITEMS = 40
/** The longest value GA4 keeps. */
const LONGEST = 100

const EMAIL = /[^\s@]+@[^\s@]+/
const PHONE = /(?:\+|\(?0)\d[\d\s().-]{7,}\d/
const ORDER_NUMBER = /\bPAD-?\s?\d/i

/** Whether a text looks like an email address, a phone number or an order number: such a text is never sent. */
export const looksPersonal = (text: string): boolean => EMAIL.test(text) || PHONE.test(text) || ORDER_NUMBER.test(text)

/** An id of a document or an order: digits and letters alone, so it is never read as a phone number. */
const ID = /^[A-Za-z0-9._-]{1,100}$/
const ID_PARAMS = new Set(['item_id', 'transaction_id'])

type Sent = string | number
function cleanValue(name: string, value: unknown): Sent | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  if (ID_PARAMS.has(name)) return ID.test(value) ? value : null
  const text = value.trim().replace(/\s+/g, ' ')
  return text === '' || looksPersonal(text) ? null : text.slice(0, LONGEST)
}

function cleanFields(names: readonly string[], given: Readonly<Record<string, unknown>>): Record<string, Sent> {
  const kept: Record<string, Sent> = {}
  for (const name of names) {
    const value = cleanValue(name, given[name])
    if (value !== null) kept[name] = value
  }
  return kept
}

/** An event's parameters as they are sent: only the ones it has here, and none that looks personal. */
export function cleanEvent(name: EventName, given: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const names: readonly string[] = EVENT_PARAMS[name]
  const { items, journey } = given
  return {
    ...cleanFields(
      names.filter((one) => one !== 'items'),
      given,
    ),
    ...(names.includes('items') && Array.isArray(items) ? { items: items.slice(0, MOST_ITEMS).map((item) => cleanFields(ITEM_PARAMS, item as Record<string, unknown>)) } : {}),
    journey: JOURNEYS.find((one) => one === journey) ?? 'other',
  }
}
