'use client'

import { useEffect, useRef, useState } from 'react'

import { useAccount } from '@/components/frame/useAccount'
import type { OrderViewOutput } from '@/contracts/order-view'
import { noteOrder } from '@/lib/analytics/purchase'
import { browserStorage, KEPT_STORAGE_KEYS, readAttempt } from '@/lib/checkout/attempt'
import { checkoutPress, SETTLE_EVERY_MS, SETTLE_FOR_MS, type PressDeps } from '@/lib/checkout/place-order'
import { PAYMENT_WORDS } from '@/lib/checkout/words'
import { askOrder, type AskOrder, type OrderRead } from '@/lib/confirmation/api'
import { takeOrderToken } from '@/lib/confirmation/link'
import { signedInLogin } from '@/lib/sign-in/supabase'

const loginToken = async (): Promise<string | null> => (await signedInLogin())?.token ?? null

/**
 * What the confirmation page (and the receipt) knows of its order:
 * - `loading`: not asked yet, or being asked;
 * - `confirmed`: paid (or refunded since), with the order; `by`: read with the customer's login (their account's
 *   buttons show) or with the link's token (a guest's page);
 * - `pending`: still being confirmed, in the Worker's words; `asking`: the page is still asking (W89a plan L21);
 * - `not_paid`: it wasn't completed and nothing was charged, in the Worker's words;
 * - `not_found`: no such order for whoever asked, in the Worker's words (or none);
 * - `no_link`: nobody is signed in and the page was opened with no link token: there is nothing to open it with;
 * - `log_in`: this browser keeps the order's unsettled payment for a signed-in customer and nobody is signed in;
 * - `fault`: no answer the page can read.
 */
export type OrderState =
  | { status: 'loading' }
  | { status: 'confirmed'; answer: OrderViewOutput & { order: NonNullable<OrderViewOutput['order']> }; by: 'login' | 'link' }
  | { status: 'pending'; message: string; asking: boolean }
  | { status: 'not_paid'; message: string }
  | { status: 'not_found'; message: string | null }
  | { status: 'no_link' }
  | { status: 'log_in'; message: string }
  | { status: 'fault' }

export type OrderReadSeams = {
  /** How the order is read: the Worker's two routes, or a story's own answers. */
  ask?: AskOrder
  /** The login's token, asked for when it is needed (Supabase renews one that has run out). */
  token?: () => Promise<string | null>
  /** The link's token as the page was opened with it (lib/confirmation/link.ts), or a story's own. */
  linkToken?: (orderId: string) => string | null
  /** W90b's order routes and what the browser keeps (lib/checkout/place-order.ts): the real ones, or a story's fakes. */
  orders?: Partial<PressDeps>
}

/**
 * Reads the order, and sees a payment still being confirmed to its end (W89a plan 6.1, L21):
 * - the order is read at once: signed in, the customer's own with their login, and if that finds none, with the link's
 *   token when the page holds one (someone else is signed in on this browser); signed out, by the link's token;
 * - while this browser still keeps the order's own attempt (lib/checkout/attempt.ts: the checkout sent the customer
 *   here with the payment still being confirmed, or closed part way), it is settled with W90b2's helper,
 *   `checkoutPress().settleAttempt`, the one place a paid order's lines leave the bag, and the order read again;
 * - an order still pending with nothing kept here (another device) is read again every 2 seconds for 30: the Worker's
 *   own check and Stripe's notice finish it.
 * It asks again when the sign-in changes, when another tab changes what the checkout keeps, when the address is given
 * another token, and when `retry` is called.
 */
export function useOrderRead(orderId: string, { ask = askOrder, token = loginToken, linkToken = takeOrderToken, orders }: OrderReadSeams = {}): { state: OrderState; retry: () => void } {
  const account = useAccount()
  const status = account.state.status
  const who = account.state.status === 'signed_in' ? `signed_in:${account.state.me.email}` : status
  const [machine] = useState(() => checkoutPress(orders))
  const [state, setState] = useState<OrderState>({ status: 'loading' })
  const [turn, setTurn] = useState(0)
  /** The link's token, kept for the page's life: once it is off the address only the tab's storage has it. */
  const held = useRef<string | null>(null)

  // Another tab's press or settle changed what the checkout keeps; or this page was given another token (a second
  // link opened in the same tab changes only what follows `#`, which draws nothing again by itself).
  useEffect(() => {
    const again = () => setTurn((now) => now + 1)
    const stored = (event: StorageEvent) => {
      if (event.key === null || KEPT_STORAGE_KEYS.includes(event.key)) again()
    }
    window.addEventListener('storage', stored)
    window.addEventListener('hashchange', again)
    return () => {
      window.removeEventListener('storage', stored)
      window.removeEventListener('hashchange', again)
    }
  }, [])

  useEffect(() => {
    // Who is signed in is not known yet: nothing is asked until it is (a guest's page is never asked as a customer's).
    if (status === 'checking') return
    let stopped = false
    const show = (next: OrderState) => {
      if (!stopped) setState(next)
    }
    const storage = orders?.storage ?? browserStorage
    const wait = orders?.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
    const now = orders?.now ?? (() => Date.now())
    held.current = linkToken(orderId) ?? held.current
    const link = held.current

    /** One read: with the login when someone is signed in, else (or when that finds none) with the link's token. */
    const read = async (): Promise<{ read: OrderRead; by: 'login' | 'link' } | null> => {
      const login = status === 'signed_in' ? await token().catch(() => null) : null
      if (login) {
        const own = await ask({ orderId, by: 'login', login })
        if (own.kind === 'answer' || own.kind === 'fault' || !link) return { read: own, by: 'login' }
      }
      return link ? { read: await ask({ orderId, by: 'link', token: link }), by: 'link' } : null
    }

    /** Shows what a read came to. True when the order is still being confirmed. */
    const shown = (result: { read: OrderRead; by: 'login' | 'link' } | null, asking: boolean): boolean => {
      const ended = (next: OrderState): false => {
        show(next)
        return false
      }
      // Nothing to open it with: nobody signed in and no link. (Who is signed in couldn't be learned: a fault, not that.)
      if (result === null) return ended(status === 'unknown' ? { status: 'fault' } : { status: 'no_link' })
      const { read: answer, by } = result
      if (answer.kind === 'fault') return ended({ status: 'fault' })
      // A login the Worker won't take, and no link to go by: as nobody signed in.
      if (answer.kind === 'signed_out') return ended({ status: 'no_link' })
      if (answer.kind === 'not_found') return ended({ status: 'not_found', message: answer.message })
      const { order } = answer.answer
      if (answer.answer.status === 'confirmed' && order) return ended({ status: 'confirmed', answer: { ...answer.answer, order }, by })
      if (answer.answer.status === 'not_paid') return ended({ status: 'not_paid', message: answer.answer.message ?? PAYMENT_WORDS.notPaid })
      show({ status: 'pending', message: answer.answer.message ?? PAYMENT_WORDS.stillConfirming, asking })
      return true
    }

    void (async () => {
      const first = await read()
      if (stopped) return
      const ours = readAttempt(storage())?.orderId === orderId
      // W106: an order this browser placed, come back to from the customer's bank.
      if (ours) noteOrder(orderId)
      let pending = shown(first, true)
      if (ours) {
        // This browser still keeps the order's own attempt: settled by the checkout's own helper, so a paid order's
        // lines leave the bag in the one place they do.
        const settled = await machine.settleAttempt(token)
        if (stopped) return
        if (settled.kind === 'not_paid') return show({ status: 'not_paid', message: settled.message })
        if (settled.kind === 'refused') return show({ status: 'log_in', message: settled.refusal.message })
        if (settled.kind === 'pending') return show({ status: 'pending', message: settled.message, asking: false })
        // Paid (or nothing left to settle: another tab did): what the order is now.
        if (settled.kind !== 'no_answer' && settled.kind !== 'busy') pending = shown(await read(), true)
      }
      // Still being confirmed, with nothing more of it kept here: asked again every 2 seconds for 30 (L21).
      const started = now()
      while (pending && !stopped) {
        if (now() - started >= SETTLE_FOR_MS) {
          setState((last) => (stopped || last.status !== 'pending' ? last : { ...last, asking: false }))
          return
        }
        await wait(SETTLE_EVERY_MS)
        if (stopped) return
        const next = await read()
        if (stopped) return
        // A read that had no answer leaves the page as it was, and is asked again.
        if (next?.read.kind !== 'fault') pending = shown(next, true)
      }
    })()
    return () => {
      stopped = true
    }
    // The seams are the page's own for its whole life (a story's are made once).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, who, turn])

  return {
    state,
    retry: () => {
      setState({ status: 'loading' })
      setTurn((now) => now + 1)
    },
  }
}
