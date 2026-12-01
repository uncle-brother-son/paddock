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
  /** What the sheet is for: the figure the card pays (the Worker's), or only saving the card. */
  sheet: WalletFor
  /** A membership is bought: its card is kept for renewals, and Apple Pay is asked for a recurring payment. */
  keepCard: boolean
  recurring: RecurringRequest | null
  /** The button was pressed: true opens the sheet, false doesn't (the page shows its problems, as Pay Now does). */
  onPress: () => boolean
  onConfirm: (sheet: WalletSheet) => void
  onCancel: () => void
  onShown: (shown: boolean) => void
  /** The order is being placed or paid: the button can't be pressed again. */
  busy: boolean
  busyWords: string
}

/**
 * W90b (WQ128): Stripe's own Apple Pay or Google Pay button (the Express Checkout Element) in Pay Now's place, the same
 * size, in the wallet's light style, with only the wallet chosen. A wallet's sheet can only be opened by the wallet's
 * own button, so this is the Pay button when a wallet is chosen. It is made again when the wallet, or what the sheet is
 * for, changes; the figure alone is set in place.
 */
export function WalletButton(props: WalletButtonProps) {
  const { seam, wallet, keepCard, busy, busyWords } = props
  const mode = props.sheet.mode
  const amount = props.sheet.amount
  const holder = useRef<HTMLDivElement>(null)
  const mounted = useRef<MountedWallet | null>(null)
  const latest = useRef(props)
  useEffect(() => {
    latest.current = props
  })

  useEffect(() => {
    const box = holder.current
    if (!box) return
    const made = seam.mountWallet(box, {
      wallet,
      mode,
      amount: latest.current.sheet.amount,
      keepCard,
      height: WALLET_HEIGHT,
      radius: getComputedStyle(box).borderTopLeftRadius,
      recurring: () => latest.current.recurring,
      onPress: () => latest.current.onPress(),
      onConfirm: (sheet) => latest.current.onConfirm(sheet),
      onCancel: () => latest.current.onCancel(),
      onShown: (shown) => latest.current.onShown(shown),
    })
    mounted.current = made
    return () => {
      mounted.current = null
      made.unmount()
    }
  }, [seam, wallet, mode, keepCard])

  useEffect(() => {
    mounted.current?.setAmount(amount)
  }, [amount])

  return (
    <>
      <div ref={holder} data-wallet-button={wallet} inert={busy} className="h-40 w-full overflow-clip rounded-s" />
      <BusyNote busy={busy} words={busyWords} />
    </>
  )
}
