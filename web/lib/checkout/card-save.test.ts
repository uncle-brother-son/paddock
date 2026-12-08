import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CardFieldOptions, StripeOutcome, WalletOptions, WalletSheet } from './payment-seam'
import * as real from './stripe'

// W92h: a card-save's id, as the real seam (lib/checkout/stripe.ts) answers it. The account's Update card and Add card
// give that id to the Worker, which reads the card-save from Stripe itself (it takes nothing here on trust). So the seam
// answers it whenever Stripe was asked to confirm a card-save, whatever Stripe said, and never for a payment or when
// nothing was given to Stripe. Stripe.js is faked: what it was asked, and what it answers.

type Answer = { setupIntent?: { id: string }; error?: { type: string; message?: string; setup_intent?: { id: string } } }

/** Stripe.js as the card's fields and a wallet's button meet it, faked. `throws`: the call that never answers (a dropped connection). */
function fakeStripeJs(script: { cardSetup?: Answer; setup?: Answer; throws?: 'confirmCardSetup' | 'confirmSetup' } = {}) {
  const asked: unknown[][] = []
  const handlers = new Map<string, (event: unknown) => void>()
  const element = {
    on: (name: string, handler: (event: unknown) => void) => {
      handlers.set(name, handler)
      return element
    },
    mount: () => {},
    destroy: () => {},
    focus: () => {},
  }
  const lost = () => Promise.reject(new TypeError('Failed to fetch'))
  const stripe = {
    elements: () => ({ update: () => {}, submit: async () => ({}), create: () => element }),
    confirmCardSetup: async (clientSecret: string, data: { payment_method: { billing_details: unknown } }) => {
      asked.push(['confirmCardSetup', clientSecret, data.payment_method.billing_details])
      return script.throws === 'confirmCardSetup' ? lost() : (script.cardSetup ?? {})
    },
    confirmCardPayment: async (clientSecret: string) => {
      asked.push(['confirmCardPayment', clientSecret])
      return { paymentIntent: { id: 'pi_1' } }
    },
    confirmSetup: async (options: { clientSecret: string; confirmParams: { return_url: string }; redirect: string }) => {
      asked.push(['confirmSetup', options.clientSecret, options.confirmParams.return_url, options.redirect])
      return script.throws === 'confirmSetup' ? lost() : (script.setup ?? {})
    },
    confirmPayment: async (options: { clientSecret: string; confirmParams: { return_url: string }; redirect: string }) => {
      asked.push(['confirmPayment', options.clientSecret, options.confirmParams.return_url, options.redirect])
      return { paymentIntent: { id: 'pi_1' } }
    },
  }
  type Load = NonNullable<Parameters<typeof real.stripeSeam>[0]>
  return { load: (async () => stripe) as unknown as Load, asked, send: (name: string, event: unknown = {}) => handlers.get(name)?.(event) }
}

const BOX = {} as HTMLElement
const FIELD: CardFieldOptions = {
  placeholder: 'Card number',
  look: { fontFamily: 'sans-serif', fontSize: '14px', fontWeight: '400', fontVariantNumeric: 'normal', color: '#fff', placeholderColor: '#999', fontSource: null },
  onReady: () => {},
  onChange: () => {},
  onFocus: () => {},
}
const BILLING = { name: 'Bob Test', postcode: 'HX7 6AA' }
/** A card-save's client secret in Stripe's shape: its id, "_secret_", and the secret. */
const SECRET = 'seti_1Abc23_secret_XyZ'

/** The seam with the card's number field in the page (Stripe confirms the card from it). */
async function withCardField(js: ReturnType<typeof fakeStripeJs>) {
  const seam = real.stripeSeam(js.load)
  seam.mountCardField('cardNumber', BOX, FIELD)
  await Promise.resolve()
  await Promise.resolve()
  return seam
}

/** The seam with a wallet's button whose sheet the customer has agreed in: what the page is handed. */
async function withWalletSheet(js: ReturnType<typeof fakeStripeJs>, over: Partial<WalletOptions> = {}): Promise<WalletSheet> {
  const handed: { sheet: WalletSheet | null } = { sheet: null }
  const options: WalletOptions = {
    wallet: 'apple_pay',
    mode: 'setup',
    amount: 0,
    keepCard: true,
    height: 40,
    radius: '4px',
    recurring: () => null,
    chosen: () => true,
    onPress: () => true,
    onConfirm: (sheet) => {
      handed.sheet = sheet
    },
    onCancel: () => {},
    onShown: () => {},
    ...over,
  }
  const mounted = real.stripeSeam(js.load).mountWallet(BOX, options)
  await Promise.resolve()
  await Promise.resolve()
  js.send('confirm', { paymentFailed: () => {} })
  // Nothing is left running for the button (its wait for a first answer, the look for its frame).
  mounted.unmount()
  if (!handed.sheet) throw new Error('the wallet’s sheet was never handed to the page')
  return handed.sheet
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('setupIntentIdOf', () => {
  it('the id Stripe’s answer names; with none, the id the client secret starts with; nothing from a secret that isn’t a card-save’s', () => {
    expect(real.setupIntentIdOf(SECRET, { id: 'seti_answered' })).toBe('seti_answered')
    expect(real.setupIntentIdOf(SECRET)).toBe('seti_1Abc23')
    expect(real.setupIntentIdOf(SECRET, null)).toBe('seti_1Abc23')
    expect(real.setupIntentIdOf(SECRET, {})).toBe('seti_1Abc23')
    // An id with an underscore of its own is read up to "_secret_".
    expect(real.setupIntentIdOf('seti_1Abc_23_secret_XyZ')).toBe('seti_1Abc_23')
    expect([real.setupIntentIdOf('pi_1Abc23_secret_XyZ'), real.setupIntentIdOf('seti_1Abc23'), real.setupIntentIdOf('')]).toEqual([undefined, undefined, undefined])
  })
})

describe('a typed card (confirmCard)', () => {
  it('a card-save Stripe confirmed: its id from Stripe’s answer, no words; Stripe is given the page’s name and postcode', async () => {
    const js = fakeStripeJs({ cardSetup: { setupIntent: { id: 'seti_confirmed' } } })
    const seam = await withCardField(js)
    expect(await seam.confirmCard({ kind: 'setup', clientSecret: SECRET }, BILLING)).toEqual({ cardWords: null, setupIntentId: 'seti_confirmed' })
    expect(js.asked).toEqual([['confirmCardSetup', SECRET, { name: 'Bob Test', address: { postal_code: 'HX7 6AA', country: 'GB' } }]])
  })

  it('a card the bank refused: the bank’s words, and the id on Stripe’s error (the page shows the words and sends nothing)', async () => {
    const js = fakeStripeJs({ cardSetup: { error: { type: 'card_error', message: 'Your card was declined.', setup_intent: { id: 'seti_declined' } } } })
    const seam = await withCardField(js)
    expect(await seam.confirmCard({ kind: 'setup', clientSecret: SECRET }, BILLING)).toEqual({ cardWords: 'Your card was declined.', setupIntentId: 'seti_declined' })
  })

  it('an answer that names no card-save, or no answer at all (a dropped connection): the id the secret starts with, so the Worker can say how it ended', async () => {
    const fault: StripeOutcome = { cardWords: null, setupIntentId: 'seti_1Abc23' }
    const unnamed = await withCardField(fakeStripeJs({ cardSetup: { error: { type: 'api_connection_error', message: 'We are experiencing issues connecting to our payments provider.' } } }))
    expect(await unnamed.confirmCard({ kind: 'setup', clientSecret: SECRET }, BILLING)).toEqual(fault)
    const dropped = await withCardField(fakeStripeJs({ throws: 'confirmCardSetup' }))
    expect(await dropped.confirmCard({ kind: 'setup', clientSecret: SECRET }, BILLING)).toEqual(fault)
  })

  it('nothing given to Stripe (its field isn’t in the page, or Stripe.js isn’t there): no id, so the page sends nothing', async () => {
    const js = fakeStripeJs()
    expect(await real.stripeSeam(js.load).confirmCard({ kind: 'setup', clientSecret: SECRET }, BILLING)).toEqual({ cardWords: null })
    const none = (async () => null) as NonNullable<Parameters<typeof real.stripeSeam>[0]>
    expect(await real.stripeSeam(none).confirmCard({ kind: 'setup', clientSecret: SECRET }, BILLING)).toEqual({ cardWords: null })
    expect(js.asked).toEqual([])
  })

  it('a payment has no card-save id (the checkout’s, unchanged)', async () => {
    const js = fakeStripeJs()
    const seam = await withCardField(js)
    expect(await seam.confirmCard({ kind: 'payment', clientSecret: 'pi_1Abc23_secret_XyZ' }, BILLING)).toEqual({ cardWords: null })
    expect(js.asked).toEqual([['confirmCardPayment', 'pi_1Abc23_secret_XyZ']])
  })
})

describe('a wallet’s sheet (mountWallet)', () => {
  it('a card-save confirmed from the sheet: its id; were a redirect ever asked for, back to the page that gave its own address', async () => {
    vi.stubGlobal('window', { location: { origin: 'https://paddock.test' } })
    const js = fakeStripeJs({ setup: { setupIntent: { id: 'seti_wallet' } } })
    const sheet = await withWalletSheet(js, { returnTo: '/account/details' })
    expect(await sheet.confirm({ kind: 'setup', clientSecret: SECRET })).toEqual({ cardWords: null, setupIntentId: 'seti_wallet' })
    expect(js.asked).toEqual([['confirmSetup', SECRET, 'https://paddock.test/account/details', 'if_required']])
  })

  it('with no address given, the checkout’s (unchanged): a payment there, and a membership’s card-save', async () => {
    vi.stubGlobal('window', { location: { origin: 'https://paddock.test' } })
    const js = fakeStripeJs()
    const sheet = await withWalletSheet(js, { mode: 'payment', amount: 7000 })
    expect(await sheet.confirm({ kind: 'payment', clientSecret: 'pi_1Abc23_secret_XyZ' })).toEqual({ cardWords: null })
    expect(await sheet.confirm({ kind: 'setup', clientSecret: SECRET })).toEqual({ cardWords: null, setupIntentId: 'seti_1Abc23' })
    expect(js.asked).toEqual([
      ['confirmPayment', 'pi_1Abc23_secret_XyZ', 'https://paddock.test/checkout', 'if_required'],
      ['confirmSetup', SECRET, 'https://paddock.test/checkout', 'if_required'],
    ])
  })

  it('the bank’s refusal, a fault, and no answer at all each still carry the card-save’s id', async () => {
    vi.stubGlobal('window', { location: { origin: 'https://paddock.test' } })
    const declined = await withWalletSheet(fakeStripeJs({ setup: { error: { type: 'card_error', message: 'Your card was declined.', setup_intent: { id: 'seti_declined' } } } }))
    expect(await declined.confirm({ kind: 'setup', clientSecret: SECRET })).toEqual({ cardWords: 'Your card was declined.', setupIntentId: 'seti_declined' })
    const fault = await withWalletSheet(fakeStripeJs({ setup: { error: { type: 'api_error' } } }))
    expect(await fault.confirm({ kind: 'setup', clientSecret: SECRET })).toEqual({ cardWords: null, setupIntentId: 'seti_1Abc23' })
    const dropped = await withWalletSheet(fakeStripeJs({ throws: 'confirmSetup' }))
    expect(await dropped.confirm({ kind: 'setup', clientSecret: SECRET })).toEqual({ cardWords: null, setupIntentId: 'seti_1Abc23' })
  })
})
