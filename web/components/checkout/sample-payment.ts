import { ATTEMPT_STORAGE_KEY, type AttemptStorage } from '@/lib/checkout/attempt'
import type { CardFieldName, FieldLook, PaymentSeam, StripeOutcome, WalletKind } from '@/lib/checkout/payment-seam'
import type { PressDeps, PressLock } from '@/lib/checkout/place-order'

// W90b: Stripe and the Worker's order routes as the stories and the page's tests fake them. Nothing here reaches
// Stripe or the Worker: a fake card field is a plain box that only says whether it looks whole, the wallet's button is a
// plain button, and the order routes answer what the story scripts. The page under test is the real one.

/** Which wallets' own buttons are drawn on the faked device. */
export type WalletsHere = { applePay: boolean; googlePay: boolean }

/** What the faked Stripe does, and a note of what it was asked. */
export type FakeStripeScript = {
  /** Stripe can't be used at all (no key, the script blocked). */
  ready?: boolean
  /**
   * The wallets whose own button is there, and says so (both, unless said); the other's says it is not. W92i (the W92h
   * report's noticed 11): with Stripe not there at all (`ready: false`), neither, unless said.
   */
  wallets?: WalletsHere
  /**
   * W90d3: wallets whose button draws nothing and never says anything at all: what Stripe.js does when it refuses what
   * it was asked (it throws inside itself and the element sends no event, as the button did on Wayne's iPhone).
   */
  silent?: readonly WalletKind[]
  /** W90d3: how long each wallet's button takes to say anything, in milliseconds (at once, unless said). */
  saysAfterMs?: number
  /** What Stripe answers when a card (typed, or the saved one) is confirmed. */
  card?: StripeOutcome
  /** What the wallet's sheet answers when it is confirmed. */
  wallet?: StripeOutcome
}

export type FakeStripe = PaymentSeam & {
  asked: string[]
  /** W90d3: how many times each wallet's button has been made (a wallet chosen shows the button that was offered: none is made for it). */
  made: Record<WalletKind, number>
  /** W90d3: the wallet's button goes: Stripe says the wallet can no longer be used here, and its button is no longer drawn. */
  lose: (wallet: WalletKind) => void
  /** W90d3: and comes back: Stripe says the wallet can be used here after all, and draws its button again. */
  back: (wallet: WalletKind) => void
  /** W90d3: whether the page says this wallet's button is the one on show now (what the real seam's look for a drawn button goes by). */
  onShow: (wallet: WalletKind) => boolean
}

const digits = (text: string): string => text.replace(/\D/g, '')

/** How each fake field reads what is typed: whole, or wrong in Stripe's own words. */
const READ: Record<CardFieldName, (text: string) => { complete: boolean; error: string | null }> = {
  cardNumber: (text) => {
    const number = digits(text)
    if (number.length >= 16 && /^0+$/.test(number)) return { complete: false, error: 'Your card number is invalid.' }
    return { complete: number.length >= 16, error: null }
  },
  cardExpiry: (text) => {
    const date = digits(text)
    if (date.length >= 4 && date.slice(2) < '26') return { complete: false, error: 'Your card’s expiry year is in the past.' }
    return { complete: date.length >= 4, error: null }
  },
  cardCvc: (text) => ({ complete: digits(text).length >= 3, error: null }),
}

/** What Stripe says of a field left part-typed, once it loses focus. */
const INCOMPLETE: Record<CardFieldName, string> = {
  cardNumber: 'Your card number is incomplete.',
  cardExpiry: 'Your card’s expiry date is incomplete.',
  cardCvc: 'Your card’s security code is incomplete.',
}

/** Stripe, faked: plain fields in the page's boxes (drawn with the look the page read from its tokens) and a plain wallet button. */
export function fakeStripe(script: FakeStripeScript = {}): FakeStripe {
  const asked: string[] = []
  const here = script.wallets ?? { applePay: script.ready !== false, googlePay: script.ready !== false }
  const silent = script.silent ?? []
  const made: Record<WalletKind, number> = { apple_pay: 0, google_pay: 0 }
  /** Each wallet's buttons now in the page, for `lose`, `back` and `onShow`. */
  const mounted: Record<WalletKind, Set<{ lose: () => void; back: () => void; chosen: () => boolean }>> = { apple_pay: new Set(), google_pay: new Set() }
  return {
    asked,
    made,
    lose: (wallet) => {
      for (const button of [...mounted[wallet]]) button.lose()
    },
    back: (wallet) => {
      for (const button of [...mounted[wallet]]) button.back()
    },
    onShow: (wallet) => [...mounted[wallet]].some((button) => button.chosen()),
    ready: async () => script.ready ?? true,
    mountCardField: (field, container, options) => {
      if (script.ready === false) return { focus: () => {}, unmount: () => {}, restyle: () => {} }
      const input = container.ownerDocument.createElement('input')
      input.setAttribute('aria-label', options.placeholder)
      input.setAttribute('data-fake-stripe', field)
      input.placeholder = options.placeholder
      input.autocomplete = 'off'
      input.className = 'block w-full bg-transparent outline-none placeholder:text-text-muted-primary'
      const dress = (look: FieldLook) => Object.assign(input.style, { color: look.color, fontFamily: look.fontFamily, fontSize: look.fontSize, fontWeight: look.fontWeight, fontVariantNumeric: look.fontVariantNumeric })
      dress(options.look)
      const say = (blurred: boolean) => {
        const read = READ[field](input.value)
        const part = blurred && input.value !== '' && !read.complete && read.error === null
        options.onChange({ empty: input.value === '', complete: read.complete, error: part ? INCOMPLETE[field] : read.error })
      }
      input.addEventListener('input', () => say(false))
      input.addEventListener('focus', () => options.onFocus(true))
      input.addEventListener('blur', () => {
        options.onFocus(false)
        say(true)
      })
      container.appendChild(input)
      options.onReady()
      return { focus: () => input.focus(), unmount: () => input.remove(), restyle: dress }
    },
    confirmCard: async (payment, billing) => {
      asked.push(`card ${payment.kind} ${billing.name} ${billing.postcode}`)
      return script.card ?? { cardWords: null }
    },
    confirmSavedCard: async (payment) => {
      asked.push(`saved card ${payment.kind}`)
      return script.card ?? { cardWords: null }
    },
    mountWallet: (container, options) => {
      made[options.wallet] += 1
      const quiet = silent.includes(options.wallet)
      const shown = !quiet && (options.wallet === 'apple_pay' ? here.applePay : here.googlePay)
      const button = container.ownerDocument.createElement('button')
      let gone = false
      /** The button says what it is, once: drawn, or not. A silent one never does. */
      const say = () => {
        if (!gone && !quiet) options.onShown(shown)
      }
      const mine = {
        lose: () => {
          button.remove()
          if (!gone) options.onShown(false)
        },
        back: () => {
          if (gone) return
          container.appendChild(button)
          options.onShown(true)
        },
        chosen: () => options.chosen(),
      }
      mounted[options.wallet].add(mine)
      if (shown) {
        button.type = 'button'
        button.textContent = options.wallet === 'apple_pay' ? 'Apple Pay' : 'Google Pay'
        button.setAttribute('data-fake-wallet', options.wallet)
        // The wallet's light style, Pay Now's size.
        Object.assign(button.style, { display: 'block', width: '100%', height: `${options.height}px`, background: '#fff', color: '#000', borderRadius: options.radius, cursor: 'pointer' })
        button.addEventListener('click', () => {
          if (!options.onPress()) return void asked.push('sheet not opened')
          asked.push(`sheet ${options.mode} ${options.amount}${options.recurring() ? ' recurring' : ''}`)
          options.onConfirm({
            submit: async () => ({ ok: true }),
            confirm: async (payment) => {
              asked.push(`wallet ${payment.kind}`)
              return script.wallet ?? { cardWords: null }
            },
            failed: () => void asked.push('sheet failed'),
          })
        })
        container.appendChild(button)
      }
      if (script.saysAfterMs) setTimeout(say, script.saysAfterMs)
      else queueMicrotask(say)
      return {
        setAmount: (amount) => void asked.push(`amount ${amount}`),
        unmount: () => {
          gone = true
          mounted[options.wallet].delete(mine)
          button.remove()
        },
      }
    },
  }
}

/** One answer of a faked route: the Worker's answer (a status and its body), or none at all. */
export type FakeAnswer = { status: number; body: unknown } | 'no answer'

/** The order route's answer for an order placed (contracts/website-order.ts). */
export const placed = (data: { orderId: string; status: 'paid' | 'pending_payment'; token?: string; payment?: { kind: 'payment' | 'setup'; clientSecret?: string; amount: string; savedCard: boolean } | null }): FakeAnswer => ({
  status: 200,
  body: { ok: true, data: { orderNumber: 'PAD-10046', payment: null, ...data } },
})

/** A refusal in the Worker's words, with its reason and what it is about. */
export const refusedWith = (status: number, details: { reason: string; message: string } & Record<string, unknown>): FakeAnswer => ({ status, body: { ok: false, error: { code: 'REFUSED', message: details.message, details } } })

/** Settle's answer. */
export const settled = (status: 'paid' | 'pending' | 'not_paid', message?: string): FakeAnswer => ({ status: 200, body: { ok: true, data: { orderId: 'order-1', status, ...(message ? { message } : {}) } } })

export type FakeOrders = Partial<PressDeps> & {
  /** Every request sent, in order: its address, its headers and its body as text. */
  sent: { address: string; headers: Record<string, string>; body: string }[]
  /** What the browser's storage holds now. */
  kept: Map<string, string>
  /** Lets a settle that was held (`settleHeld`) answer. */
  release: () => void
}

/** When the faked clock starts (epoch milliseconds). */
export const FAKE_NOW = 1_800_000_000_000

/** What an earlier visit left in the browser's storage: an order awaiting its payment (W90b2: with its time and its lines). */
export const keptAttempt = (attempt: { orderId: string; key: string; token: string | null; at?: number; lines?: string[] }): Map<string, string> =>
  new Map([[ATTEMPT_STORAGE_KEY, JSON.stringify({ at: FAKE_NOW - 60_000, lines: [], ...attempt })]])

/**
 * The browser's lock between its tabs, faked (W90b2, S7): one holder at a time. A press that finds it taken is told
 * so at once; a settle waits its turn. Two presses given the same one are two tabs of one browser.
 */
export function fakeLock(): PressLock {
  let queued = 0
  let last: Promise<unknown> = Promise.resolve()
  return async (wait, run) => {
    if (!wait && queued > 0) return null
    queued += 1
    const turn = last.then(run)
    last = turn.then(
      () => {
        queued -= 1
      },
      () => {
        queued -= 1
      }
    )
    return turn
  }
}

/**
 * The Worker's two order routes and their settles, faked: each answers its script in order (the last answer again,
 * once it runs out). Time is the story's own: a wait takes no time, and moves the clock on by what was waited.
 * `settleHeld`: settle's answer waits until the story lets it go (the Worker taking its time). The lock between tabs is
 * the fake's own, so two presses made from one fake are two tabs of one browser, and no story waits on another's.
 */
export function fakeOrders(script: { order?: readonly FakeAnswer[]; settle?: readonly FakeAnswer[]; settleHeld?: boolean }, kept: Map<string, string> = new Map()): FakeOrders {
  const sent: FakeOrders['sent'] = []
  let clock = FAKE_NOW
  let orders = 0
  let settles = 0
  let release = () => {}
  const held = script.settleHeld ? new Promise<void>((done) => (release = done)) : Promise.resolve()
  const storage: AttemptStorage = {
    getItem: (name) => kept.get(name) ?? null,
    setItem: (name, value) => void kept.set(name, value),
    removeItem: (name) => void kept.delete(name),
  }
  const next = (answers: readonly FakeAnswer[] | undefined, turn: number): FakeAnswer => answers?.[Math.min(turn, answers.length - 1)] ?? 'no answer'
  return {
    sent,
    kept,
    release: () => release(),
    fetch: async (address, init) => {
      sent.push({ address, headers: { ...(init.headers as Record<string, string>) }, body: String(init.body ?? '') })
      if (address.endsWith('/settle')) await held
      const answer = address.endsWith('/settle') ? next(script.settle, settles++) : next(script.order, orders++)
      if (answer === 'no answer') throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } })
    },
    newKey: () => `press-key-${(orders + 1).toString().padStart(4, '0')}-${sent.length.toString().padStart(4, '0')}`,
    storage: () => storage,
    wait: async (ms) => {
      clock += ms
    },
    now: () => clock,
    lock: fakeLock(),
  }
}
