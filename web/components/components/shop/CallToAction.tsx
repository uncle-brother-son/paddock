'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'

import { useTrackOnce } from '@/components/analytics/useTracked'
import { BigButton } from '@/components/ui/buttons/Button'
import { QuantityStepper } from '@/components/ui/form-controls/QuantityStepper'
import { Toggle } from '@/components/ui/form-controls/Toggle'
import type { ShopAvailabilityRouteOutput, ShopEventAvailabilityRouteOutput } from '@/contracts/shop'
import { track } from '@/lib/analytics/ga'
import { itemOf, withValue } from '@/lib/analytics/items'
import { readEventAvailability } from '@/lib/events/availability'
import { eventLive, type EventPrice, type EventView } from '@/lib/events/event'
import { EVENT_CANCELLED, spacesLine } from '@/lib/events/format'
import { signIn } from '@/lib/frame/sign-in'
import { readAvailability } from '@/lib/shop/availability'
import { addToBag, productDetail, thisPage, type BagPicture } from '@/lib/shop/bag'
import {
  amountOf,
  choiceFor,
  firstChoice,
  FORMAT_LABELS,
  GIFT_CARD_FORMATS,
  giftCardAddress,
  missingLabel,
  NO_RECIPIENT,
  OTHER_PROMPT,
  otherFor,
  priceShown,
  recipientWrong,
  type GiftCardFormat,
  type GiftCardView,
  type Recipient,
} from '@/lib/shop/gift-card'
import { productSizes, type PriceLine, type ProductView } from '@/lib/shop/product'

import { AmountField } from './AmountField'
import { ColourField } from './ColourField'
import { SendToRecipientToggle } from './SendToRecipientToggle'
import { SizeField } from './SizeField'

/** A product's price line: the price before a sale struck through, the price ("From" while the sizes differ), and the member's. */
function ProductPrice({ price }: { price: PriceLine }) {
  if (price.now === null) return null
  return (
    <p className="flex flex-wrap items-baseline gap-8">
      {price.before !== null ? (
        <s className="text-copy-14 text-text-muted-primary">
          <span className="sr-only">Was </span>
          {price.before}
        </s>
      ) : null}
      <span className="text-copy-14 text-text-primary">{price.from ? `From ${price.now}` : price.now}</span>
      {price.member !== null ? <span className="text-copy-14 text-text-muted-primary">(Member from {price.member})</span> : null}
    </p>
  )
}

/** An event's price line (Type=event): the public price and "(Member from £X)", or for a members-only event its member price and "Member Only". */
function EventPriceLine({ price }: { price: EventPrice }) {
  if (price.now === null) return null
  return (
    <p className="flex flex-wrap items-baseline gap-8">
      <span className="text-copy-14 text-text-primary">{price.now}</span>
      {price.memberOnly ? <span className="text-copy-14 text-text-primary">Member Only</span> : null}
      {price.member !== null ? <span className="text-copy-14 text-text-muted-primary">(Member from {price.member})</span> : null}
    </p>
  )
}

const [DIGITAL, PHYSICAL] = GIFT_CARD_FORMATS

const FORMAT_OPTIONS = [
  { value: DIGITAL, label: FORMAT_LABELS[DIGITAL] },
  { value: PHYSICAL, label: FORMAT_LABELS[PHYSICAL] },
] as const

const NOTHING_WRONG = { name: null, email: null }

export type ProductCallToAction = {
  type: 'product'
  /** W87: `picture`: the gallery's first, for the product's line in the bag. */
  product: Pick<ProductView, 'id' | 'name' | 'colourName' | 'price' | 'sizes' | 'soldOut' | 'tag' | 'colours' | 'fulfilment'> & { picture?: BagPicture | null }
  /**
   * The product's sizes now, asked once the page has loaded (lib/shop/availability.ts). Storybook and tests give
   * their own, or null to ask nothing.
   */
  readSizes?: ((product: string) => Promise<ShopAvailabilityRouteOutput | null>) | null
}

export type EventCallToAction = {
  type: 'event'
  /** W87: `picture`: the gallery's first, for the event's line in the bag. */
  event: Pick<EventView, 'id' | 'name' | 'when' | 'startsAt' | 'live'> & { picture?: BagPicture | null }
  /**
   * The event's spaces, state and prices now, asked once the page has loaded (lib/events/availability.ts). Storybook
   * and tests give their own, or null to ask nothing.
   */
  readLive?: ((event: string) => Promise<ShopEventAvailabilityRouteOutput | null>) | null
}

export type GiftCardCallToAction = {
  type: 'gift card'
  /** W87: `picture`: the gallery's first for how it is sent, for the card's line in the bag. W90c6: `lines`, under the button. */
  giftCard: Pick<GiftCardView, 'id' | 'name' | 'amounts' | 'other' | 'lines'> & { picture?: BagPicture | null }
  /** How it is sent: the page's switch, which also swaps the gallery beside these details. */
  format: GiftCardFormat
  onFormat: (format: GiftCardFormat) => void
}

type CallToActionProps =
  | (ProductCallToAction & {
      /** The ProductInfoContainer's id, which the sizes are named from. */
      id: string
      /** Opens the info panel on its Size Guide; null when the product has no guide. */
      onSizeGuide: (() => void) | null
    })
  | EventCallToAction
  | GiftCardCallToAction

/**
 * Figma "CallToAction" (04 Components > Shop, 1684:39401): the purchase box at the top of a ProductInfoContainer,
 * one for each Type: the name in H2, the price line, what is chosen, and the button with the line under it.
 */
export function CallToAction(props: CallToActionProps) {
  if (props.type === 'product') return <ProductBox {...props} />
  if (props.type === 'event') return <EventBox {...props} />
  return <GiftCardBox {...props} />
}

/**
 * Type=product: the name, the price line, the colours of its family (ColourField), its sizes (SizeField), the button
 * and the line under it. Its states, as drawn: non-member ("Add to bag"); select size ("Please select a size" in
 * Text/Error under the sizes, when the button is pressed with none picked); sold out (every size struck through, the
 * button disabled and reading "Sold out"). The member's state waits for accounts. A press with a size picked goes to
 * the one `addToBag()` seam (lib/shop/bag.ts; W87, WQ111: the button stays, and the header's count goes up). While a size is still to
 * pick, a mouse over the button slides its label up and "Select size" in from beneath (WQ51); the button's name stays.
 *
 * The sizes it is sent with may be up to a minute old, so once it has loaded it asks the availability route and
 * shows what that says: a size that sold out in between is struck through, and no longer the one picked.
 */
function ProductBox({ product, readSizes = readAvailability, id, onSizeGuide }: Extract<CallToActionProps, { type: 'product' }>) {
  const [live, setLive] = useState({ sizes: product.sizes, soldOut: product.soldOut })
  const [chosen, setChosen] = useState<string | null>(null)
  const [asked, setAsked] = useState(false)

  useEffect(() => {
    if (!readSizes) return
    const stop = new AbortController()
    readSizes(product.id).then((now) => {
      if (now && !stop.signal.aborted) setLive({ sizes: productSizes(now.sizes), soldOut: now.soldOut })
    })
    return () => stop.abort()
  }, [product.id, readSizes])

  const { sizes, soldOut } = live
  // A product that comes in one size only has no size to pick: that one is the size.
  const named = sizes.flatMap((size) => (size.size === null ? [] : [{ ...size, size: size.size }]))
  const picked = named.find((size) => size.size === chosen && size.available) ?? null
  const needsSize = named.length > 0 && picked === null
  const wrong = asked && needsSize && !soldOut
  // W106: the product as Google Analytics knows it, at the price shown.
  const item = itemOf('shop', { id: product.id, name: product.name, price: (picked?.price ?? product.price).now, quantity: 1, variant: picked?.size })
  useTrackOnce(product.id, (to) => track('view_item', withValue([item]), to))
  const pick = (size: string) => {
    setChosen(size)
    track('item_option_chosen', { item_id: product.id, item_name: product.name, option: 'size', choice: size, journey: 'shop' })
  }

  const add = () => {
    if (soldOut) return
    if (needsSize) return setAsked(true)
    const size = picked?.size ?? null
    // WQ125: the line links back to this page, this colour's.
    if (addToBag({ product: product.id, size }, { name: product.name, detail: productDetail(product.colourName, size), picture: product.picture ?? null, href: thisPage() })) track('add_to_cart', withValue([item]))
  }

  return (
    <div className="flex flex-col gap-32">
      <div className="flex flex-col gap-24">
        {/* WQ154 (Wayne, 1 Dec; Figma CallToAction Type=product, the Header's first line, 1802:39233): the product
            card's own tag ("New In", "15% Off"), in the card's own type, 24px above the name. It works exactly as
            the card's: none on a product that is sold out (as the sizes asked after load say), so nothing is left
            behind when there is none. */}
        {product.tag && !soldOut ? (
          <p data-product-tag="" className="text-label-12 text-text-primary">
            {product.tag}
          </p>
        ) : null}
        {/* Wayne, 26 Nov: the colours of a family share a name, so a screen reader hears the colour with it
            ("Paddock T-Shirt, Orange": what tells one colour's page from another's when focus arrives here after
            a swatch). Nothing seen changes: the colour is drawn in its own line below. */}
        <h1 className="text-h2 text-text-primary">
          {product.name}
          {product.colourName ? <span className="sr-only">, {product.colourName}</span> : null}
        </h1>
        <div aria-live="polite">
          <ProductPrice price={picked?.price ?? product.price} />
        </div>
      </div>

      {product.colourName || product.colours.length > 0 ? <ColourField colourName={product.colourName} colours={product.colours} /> : null}

      {named.length > 0 ? <SizeField id={id} sizes={named} picked={picked?.size ?? null} wrong={wrong} onSizeGuide={onSizeGuide} onPick={pick} /> : null}

      <div className="flex flex-col gap-24">
        {/* WQ51: with a size still to pick, a mouse over the button slides "Select size" in over its label. */}
        <BigButton disabled={soldOut} onClick={add} {...(needsSize && !soldOut ? { hoverLabel: 'Select size' } : {})}>
          {soldOut ? 'Sold out' : 'Add to bag'}
        </BigButton>
        {product.fulfilment ? <p className="text-copy-12 text-text-primary">{product.fulfilment}</p> : null}
      </div>
    </div>
  )
}

/**
 * Type=event: the name, the price line, the date and time in UK time, the button with what goes with it. Its states,
 * from the Worker's own state for a visitor who isn't signed in (WQ59):
 * - open, "non-member" (1684:41515): the quantity stepper, from 1 to the spaces left (WQ61), "Add to bag", and
 *   "6 spaces left" beneath. A press goes to the one `addToBag()` seam with the event and how many;
 * - members only, and members first before it opens to everyone, "member only signed out" (1709:48988): the member
 *   price with "Member Only", "Sign in" (the one `signIn()` seam: W85's popup over the page) and the spaces left;
 * - full, "sold out" (1684:41643): the button disabled, reading "Sold out", and no spaces line;
 * - started, or cancelled, "closed" (1684:41716): the button disabled, reading "Closed". A cancelled event says so
 *   under it.
 * The member's own states wait for accounts.
 *
 * What it is sent with may be up to a minute old, so once it has loaded it asks the event's route and shows what that
 * says; a quantity above the spaces now left comes down to them.
 */
function EventBox({ event, readLive = readEventAvailability }: EventCallToAction) {
  const [live, setLive] = useState(event.live)
  const [quantity, setQuantity] = useState(1)

  useEffect(() => {
    if (!readLive) return
    const stop = new AbortController()
    readLive(event.id).then((now) => {
      if (now && !stop.signal.aborted) setLive(eventLive(now))
    })
    return () => stop.abort()
  }, [event.id, readLive])

  const { state, spacesLeft, price } = live
  const open = state === 'open'
  const membersOnly = state === 'members_only' || state === 'not_released_yet'
  // Never more than are left, whatever was chosen before the spaces were asked again.
  const chosen = Math.max(1, Math.min(quantity, spacesLeft))
  const line = open || membersOnly ? spacesLine(spacesLeft) : state === 'cancelled' ? EVENT_CANCELLED : null

  // W106: the event as Google Analytics knows it, for the places chosen.
  const item = itemOf('event', { id: event.id, name: event.name, price: price.now, quantity: chosen })
  useTrackOnce(event.id, (to) => track('view_item', withValue([{ ...item, quantity: 1 }]), to))
  const add = () => {
    if (addToBag({ event: event.id, quantity: chosen }, { name: event.name, detail: null, picture: event.picture ?? null, startsAt: event.startsAt, href: thisPage() })) track('add_to_cart', withValue([item]))
  }

  return (
    <div className="flex flex-col gap-32">
      <div className="flex flex-col gap-24">
        <h1 className="text-h2 text-text-primary">{event.name}</h1>
        <div aria-live="polite">
          <EventPriceLine price={price} />
        </div>
        <p className="text-copy-14 text-text-primary">
          <time dateTime={event.startsAt}>{event.when}</time>
        </p>
      </div>

      <div className="flex flex-col">
        <div className="flex items-stretch gap-4">
          {open ? (
            <>
              <QuantityStepper value={chosen} max={spacesLeft} onChange={setQuantity} label="Number of places" />
              <BigButton className="min-w-0 flex-1" onClick={add}>
                Add to bag
              </BigButton>
            </>
          ) : membersOnly ? (
            <BigButton onClick={() => signIn()}>Sign in</BigButton>
          ) : (
            <BigButton disabled>{state === 'sold_out' ? 'Sold out' : 'Closed'}</BigButton>
          )}
        </div>
        {/* Always there, so a change after load is said to a screen reader; the line brings its own 8px, so with none it takes no room. */}
        <div aria-live="polite">{line ? <p className="mt-8 text-copy-12 text-text-muted-primary">{line}</p> : null}</div>
      </div>
    </div>
  )
}

/**
 * Type=gift card (digital 1684:40760, physical 1684:40761): the name, the price line, the Digital / Physical switch,
 * the amounts (AmountField), for a digital card "Sending to someone else?" (SendToRecipientToggle), and the button
 * with the line under it.
 * - The price line is the chosen amount; with none yet (Other, and nothing it can take typed) the lowest on sale.
 * - It opens on the lowest preset, chosen, as both page frames draw it. Switching Digital and Physical keeps the
 *   amount, and what was typed for a recipient.
 * - Other's amount is checked as it is typed (W76a's one rule: whole pounds, within the type's limits), its words
 *   under the field in the Input's error state.
 * - WQ231 (W93a): Other is for a Digital card only. A Physical card has no Other chip; switched to Physical with
 *   Other chosen, the lowest preset is the one chosen (and what the price line and Add to bag take), and Other with
 *   what was typed is there again on Digital unless a preset was picked meanwhile (lib/shop/gift-card.ts, `choiceFor`).
 * - Add to bag sends the type, how it is sent, the amount and, for a digital gift, the recipient and message to the
 *   one `addToBag()` seam. With something missing (no amount, an Other it can't take, a gift with no name or no
 *   email) it adds nothing: each field concerned says what it needs, and the first of them takes focus. While
 *   something is missing a mouse over the button slides its label up and what to do in from beneath (WQ51), and the
 *   button's name stays "Add to bag".
 */
function GiftCardBox({ giftCard, format, onFormat }: GiftCardCallToAction) {
  // The customer's own pick, kept across the switch; what is chosen is that as the format shows it (WQ231).
  const [picked, setChoice] = useState(() => firstChoice(giftCard))
  const other = otherFor(giftCard, format)
  const choice = choiceFor(picked, giftCard, format)
  const [sending, setSending] = useState(false)
  const [recipient, setRecipient] = useState<Recipient>(NO_RECIPIENT)
  // Add to bag was pressed with something missing: from then on each field says what it needs until it has it.
  const [asked, setAsked] = useState(false)
  const amountField = useRef<HTMLInputElement>(null)
  const nameField = useRef<HTMLInputElement>(null)
  const emailField = useRef<HTMLInputElement>(null)

  const amount = amountOf(choice, other)
  // Only a digital card goes to someone else by email: a physical one is posted or collected by the buyer.
  const gift = format === DIGITAL && sending
  const recipientIs = gift ? recipientWrong(recipient) : NOTHING_WRONG
  const amountWrong = amount.wrong ?? (asked && amount.empty ? OTHER_PROMPT : null)
  const nothingToBuy = choice === null
  const hoverLabel = nothingToBuy ? null : missingLabel({ amount, recipient: gift ? recipient : null })
  const price = priceShown(amount, giftCard.amounts)

  // W106: the gift card as Google Analytics knows it: its amount and how it is sent, never who it is for.
  const item = itemOf('gift_card', { id: giftCard.id, name: giftCard.name, price, quantity: 1, variant: format })
  useTrackOnce(giftCard.id, (to) => track('view_item', withValue([item]), to))
  const choseOption = (option: 'amount' | 'format', value: string) => track('item_option_chosen', { item_id: giftCard.id, item_name: giftCard.name, option, choice: value, journey: 'gift_card' })
  const choose = (next: NonNullable<typeof choice>) => {
    setChoice(next)
    // Typing in Other is one choice, not one for each figure typed.
    if (next.kind === 'preset') choseOption('amount', next.amount)
    else if (choice?.kind !== 'other') choseOption('amount', 'other')
  }

  const add = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (nothingToBuy) return
    if (amount.amount === null || recipientIs.name || recipientIs.email) {
      setAsked(true)
      const first = amount.amount === null ? amountField : recipientIs.name ? nameField : emailField
      first.current?.focus()
      return
    }
    setAsked(false)
    const added = addToBag(
      {
        giftCard: giftCard.id,
        format,
        amount: amount.amount,
        recipient: gift ? { name: recipient.name.trim(), email: recipient.email.trim(), message: recipient.message.trim() } : null,
      },
      { name: giftCard.name, detail: FORMAT_LABELS[format], picture: giftCard.picture ?? null, href: giftCardAddress(format) },
    )
    if (added) track('add_to_cart', withValue([item]))
  }

  return (
    <form noValidate onSubmit={add} className="flex flex-col gap-32">
      <div className="flex flex-col gap-24">
        <h1 className="text-h2 text-text-primary">{giftCard.name}</h1>
        <div aria-live="polite">
          {price !== null ? (
            <p data-shop="price" className="flex flex-wrap items-baseline gap-8">
              <span className="text-copy-14 text-text-primary">{price}</span>
            </p>
          ) : null}
        </div>
      </div>

      <Toggle label="How it is sent" name="format" value={format} options={FORMAT_OPTIONS} onChange={(value) => (onFormat(value), choseOption('format', value))} className="self-start" />

      {nothingToBuy ? null : <AmountField amounts={giftCard.amounts} other={other !== null} choice={choice} onChoice={(next) => next && choose(next)} wrong={amountWrong} fieldRef={amountField} />}

      {format === DIGITAL ? (
        <SendToRecipientToggle
          sending={sending}
          onSending={setSending}
          recipient={recipient}
          onRecipient={setRecipient}
          wrong={asked ? recipientIs : NOTHING_WRONG}
          nameRef={nameField}
          emailRef={emailField}
        />
      ) : null}

      <div className="flex flex-col gap-24">
        {/* WQ51: with something still missing, a mouse over the button slides what to do in over its label. */}
        <BigButton type="submit" disabled={nothingToBuy} {...(hoverLabel ? { hoverLabel } : {})}>
          {nothingToBuy ? 'Unavailable' : 'Add to bag'}
        </BigButton>
        <p data-shop="fulfilment" className="text-copy-12 text-text-primary">
          {giftCard.lines[format]}
        </p>
      </div>
    </form>
  )
}
