'use client'

import { useEffect, useRef } from 'react'

import { BusyNote } from '@/components/ui/Spinner'
import type { MountedWallet, PaymentSeam, RecurringRequest, WalletKind, WalletSheet } from '@/lib/checkout/payment-seam'
import type { WalletFor } from '@/lib/checkout/wallet'

/** Pay Now's height (Button Big=Yes: `h-40`), which Stripe's button is made to. */
const WALLET_HEIGHT = 40

export type WalletButtonProps = {
  seam: PaymentSeam
  wallet: WalletKind
  /**
   * W90d3: this wallet is the way the customer is paying, so its button is in Pay Now's place. Not chosen, the same
   * button is in the page all the same, unseen and out of reach, so that it can say whether it is there at all.
   */
  chosen: boolean
  /** What the sheet is for: the figure the card pays (the Worker's), or only saving the card. */
  sheet: WalletFor
  /** A membership is bought: its card is kept for renewals, and Apple Pay is asked for a recurring payment. */
  keepCard: boolean
  recurring: RecurringRequest | null
  /** The button was pressed: true opens the sheet, false doesn't (the page shows its problems, as Pay Now does). */
  onPress: () => boolean
  onConfirm: (sheet: WalletSheet) => void
  onCancel: () => void
  /** What the button says of itself, each time it changes (lib/checkout/payment-seam.ts): here, or not. */
  onShown: (shown: boolean) => void
  /** The order is being placed or paid: the button can't be pressed again. */
  busy: boolean
  busyWords: string
  /** W92h: the page's own address for Stripe (lib/checkout/payment-seam.ts, `returnTo`); left out, the checkout's. */
  returnTo?: string
}

/**
 * W90b (WQ128): Stripe's own Apple Pay or Google Pay button (the Express Checkout Element) in Pay Now's place, the same
 * size, in the wallet's light style, with only its own wallet. A wallet's sheet can only be opened by the wallet's own
 * button, so this is the Pay button when a wallet is chosen. It is made again when what the sheet is for changes; the
 * figure alone is set in place.
 *
 * W90d3: the button is made as soon as a card is asked for, before its wallet is offered: the page offers a wallet
 * only while that wallet's own button says its wallet can be used here (`onShown`), so the button that answers is the
 * button that is then shown. Until it is chosen it is kept at the top of the window (fixed there, so it is on screen
 * however far down the page Pay is: a browser draws a frame from another site only while it is in the window, and
 * Stripe's has no size until it is drawn, so kept there it is ready the moment its wallet is chosen), a pixel high,
 * see-through and out of reach of a pointer, the keyboard and a screen reader (`inert`). Choosing its wallet only
 * changes how its box is drawn and where: nothing is made again, so there is no second element to fail. On show, a
 * button that then draws nothing says so (the seam looks at it), and the page goes back to a card.
 */
export function WalletButton(props: WalletButtonProps) {
  const { seam, wallet, chosen, keepCard, busy, busyWords } = props
  const mode = props.sheet.mode
  const amount = props.sheet.amount
  const holder = useRef<HTMLDivElement>(null)
  const mounted = useRef<MountedWallet | null>(null)
  /** The figure the button now mounted was last given: only a change is passed on. */
  const given = useRef<number | null>(null)
  const latest = useRef(props)
  useEffect(() => {
    latest.current = props
  })

  useEffect(() => {
    const box = holder.current
    if (!box) return
    given.current = latest.current.sheet.amount
    const made = seam.mountWallet(box, {
      wallet,
      mode,
      amount: latest.current.sheet.amount,
      keepCard,
      height: WALLET_HEIGHT,
      radius: getComputedStyle(box).borderTopLeftRadius,
      recurring: () => latest.current.recurring,
      // Whether this is the button on show: only then is it ever given up on for drawing nothing.
      chosen: () => latest.current.chosen,
      // Only the way to pay can open a sheet (an unseen button is out of reach anyway).
      onPress: () => latest.current.chosen && latest.current.onPress(),
      onConfirm: (sheet) => latest.current.onConfirm(sheet),
      onCancel: () => latest.current.onCancel(),
      onShown: (shown) => latest.current.onShown(shown),
      ...(latest.current.returnTo ? { returnTo: latest.current.returnTo } : {}),
    })
    mounted.current = made
    return () => {
      mounted.current = null
      made.unmount()
    }
  }, [seam, wallet, mode, keepCard])

  useEffect(() => {
    // The button is made with the figure as it stood: it is told only when the figure has changed since.
    if (given.current === amount) return
    given.current = amount
    mounted.current?.setAmount(amount)
  }, [amount])

  return (
    <>
      <div
        ref={holder}
        data-wallet-button={wallet}
        data-wallet-chosen={chosen ? '' : undefined}
        inert={busy || !chosen}
        className={chosen ? 'h-40 w-full overflow-clip rounded-s' : 'pointer-events-none fixed top-0 left-0 h-[1px] w-full overflow-clip rounded-s opacity-0'}
      />
      {chosen ? <BusyNote busy={busy} words={busyWords} /> : null}
    </>
  )
}
