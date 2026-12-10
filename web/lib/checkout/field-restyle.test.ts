import { describe, expect, it } from 'vitest'

import type { CardFieldOptions, FieldLook } from './payment-seam'
import { stripeSeam, styleOf } from './stripe'

// WQ252 (Wayne, 10 Dec): the card fields' words are 16px under 768px wide, so a phone doesn't zoom the page in, and 14
// from there. Stripe draws its fields in frames the site's stylesheet can't reach, so a field already in the page is told
// its look again when the window crosses that width (a phone turned on its side). Stripe.js is faked: what each field was
// made with, and what it was told after.

const look = (fontSize: string): FieldLook => ({ fontFamily: 'sans-serif', fontSize, fontWeight: '400', fontVariantNumeric: 'normal', color: '#fff', placeholderColor: '#999', fontSource: null })
const OPTIONS: CardFieldOptions = { placeholder: 'Card number', look: look('14px'), onReady: () => {}, onChange: () => {}, onFocus: () => {} }
const BOX = {} as HTMLElement

/** Stripe.js as the card's fields meet it, loaded when the test says so. */
function fakeStripeJs() {
  const heard: { made: unknown[]; told: unknown[] } = { made: [], told: [] }
  const element = { on: () => element, mount: () => {}, destroy: () => {}, focus: () => {}, update: (options: unknown) => heard.told.push(options) }
  const stripe = {
    elements: () => ({
      create: (_kind: string, options: { style: unknown }) => {
        heard.made.push(options.style)
        return element
      },
    }),
  }
  let loaded: (value: unknown) => void = () => {}
  const loading = new Promise((resolve) => {
    loaded = resolve
  })
  type Load = NonNullable<Parameters<typeof stripeSeam>[0]>
  return {
    heard,
    load: (() => loading) as unknown as Load,
    arrive: async () => {
      loaded(stripe)
      await loading
      await Promise.resolve()
    },
  }
}

describe('a card field already in the page is told its look again (WQ252)', () => {
  it('Stripe’s field takes the new look as it stands: nothing is made again, so what is typed stays', async () => {
    const js = fakeStripeJs()
    const field = stripeSeam(js.load).mountCardField('cardNumber', BOX, OPTIONS)
    await js.arrive()
    expect(js.heard).toEqual({ made: [styleOf(look('14px'))], told: [] })
    field.restyle(look('16px'))
    expect(js.heard).toEqual({ made: [styleOf(look('14px'))], told: [{ style: styleOf(look('16px')) }] })
  })

  it('told before Stripe.js has loaded, the field is made in the newest look', async () => {
    const js = fakeStripeJs()
    const field = stripeSeam(js.load).mountCardField('cardCvc', BOX, OPTIONS)
    field.restyle(look('16px'))
    await js.arrive()
    expect(js.heard).toEqual({ made: [styleOf(look('16px'))], told: [] })
  })

  it('a field taken away is told nothing more', async () => {
    const js = fakeStripeJs()
    const field = stripeSeam(js.load).mountCardField('cardExpiry', BOX, OPTIONS)
    await js.arrive()
    field.unmount()
    field.restyle(look('16px'))
    expect(js.heard.told).toEqual([])
  })
})
