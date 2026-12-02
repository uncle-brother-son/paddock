import { describe, expect, it } from 'vitest'
import { GUEST_ORDER, PASS_ORDER } from '@/components/checkout/sample-confirmation'
import type { OrderView } from '@/contracts/order-view'
import { confirmationPictureAsk, orderConfirmationProps } from './compose'
import { EMAIL_PICTURES_QUERY, NO_PICTURES, PICTURE_TIMEOUT_MS, picturesFrom, readEmailPictures, type PictureFetch } from './pictures'

// Brief W89f2 item 2 (WQ146): the email's one picture read (pictures.ts). What each email shows is held in
// outbox.test.ts; here, the read itself: what it asks Sanity, what it makes of the answer, and that it never fails.

const place = { projectId: 'qx4gqx7t', dataset: 'production' }
const picture = (ref: string, alt = 'Steam on the sauna step') => ({ ref, width: 1080, height: 1350, alt, crop: null, hotspot: null })
const REF = 'image-4980ec79816b34b2e2b57192a9afba61756b37ff-864x1080-jpg'
const ask = { products: ['p1'], events: ['e1'], plans: ['plan1'], giftCard: true }

describe('W89f2: the email pictures read (pictures.ts)', () => {
  it("asks for published documents only, by id, each kind its own type, and the shop's first gift card", () => {
    expect(EMAIL_PICTURES_QUERY).toContain('*[_type == "product" && !(_id in path("drafts.**")) && _id in $products]')
    expect(EMAIL_PICTURES_QUERY).toContain('*[_type == "event" && !(_id in path("drafts.**")) && _id in $events]')
    expect(EMAIL_PICTURES_QUERY).toContain('*[_type == "membershipPlan" && !(_id in path("drafts.**")) && _id in $plans]')
    expect(EMAIL_PICTURES_QUERY).toContain('(*[_type == "giftCardType" && !(_id in path("drafts.**"))] | order(_createdAt asc))[0]')
    expect(EMAIL_PICTURES_QUERY).toMatch(/"digital": coalesce\(digitalGallery\[\][\s\S]*\)\[0\]/)
    expect(PICTURE_TIMEOUT_MS).toBe(2_000)
  })

  it("an image is its own picture; a video stands by its poster with its description as the words; one Sanity answers wrongly is no picture, the others stay", () => {
    const answer = picturesFrom(place, {
      products: [
        { id: 'p1', first: { kind: 'image', image: picture(REF, ' Front ') } },
        { id: 'p2', first: { kind: 'image', image: picture('not-an-image-reference') } },
        { id: 'p3', first: { kind: 'sound' } },
      ],
      events: [{ id: 'e1', first: { kind: 'video', url: 'https://cdn.sanity.io/files/x.mp4', mobileUrl: null, poster: picture(REF, ''), mobilePoster: null, description: 'A film of the sauna', captionsUrl: null, hasSound: false } }],
      plans: [{ id: 'plan1', first: picture(REF, '') }],
      giftCard: { digital: { kind: 'image', image: picture(REF, 'A robe') }, physical: 'nonsense' },
    })
    const src = 'https://cdn.sanity.io/images/qx4gqx7t/production/4980ec79816b34b2e2b57192a9afba61756b37ff-864x1080.jpg?w=192&h=240&fm=jpg&q=80&fit=crop'
    expect([...answer.products]).toEqual([['p1', { src, alt: 'Front' }]])
    expect([...answer.events]).toEqual([['e1', { src, alt: 'A film of the sauna' }]])
    expect([...answer.plans]).toEqual([['plan1', { src, alt: '' }]])
    expect(answer.giftCard).toEqual({ digital: { src, alt: 'A robe' }, physical: null })
    for (const nonsense of [null, 'text', { products: 'x' }, []]) expect(picturesFrom(place, nonsense).products.size).toBe(0)
  })

  it('never throws and never waits past its time: no settings, nothing asked, a fault, a late answer (aborted) are all no pictures; under a test the real Sanity is never read', async () => {
    let calls = 0
    const counting: PictureFetch = async () => {
      calls += 1
      return {}
    }
    expect(await readEmailPictures(null, ask, { fetch: counting })).toBe(NO_PICTURES)
    expect(await readEmailPictures(place, { products: [], events: [], plans: [], giftCard: false }, { fetch: counting })).toBe(NO_PICTURES)
    expect(calls).toBe(0)
    expect(await readEmailPictures(place, ask)).toBe(NO_PICTURES)
    expect(await readEmailPictures(place, ask, { fetch: () => Promise.reject(new Error('down')) })).toBe(NO_PICTURES)
    expect(await readEmailPictures(place, ask, { fetch: () => { throw new Error('at once') } })).toBe(NO_PICTURES)
    let aborted = false
    const started = Date.now()
    const late = await readEmailPictures(place, ask, {
      timeoutMs: 30,
      fetch: (_query, _params, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => {
            aborted = true
            reject(new Error('aborted'))
          })
        ),
    })
    expect(late).toBe(NO_PICTURES)
    expect(aborted).toBe(true)
    expect(Date.now() - started).toBeLessThan(1_000)
    // A read that ignores the abort and never answers (a hung connection): the email still doesn't wait past the limit.
    const deaf = Date.now()
    expect(await readEmailPictures(place, ask, { timeoutMs: 30, fetch: () => new Promise(() => {}) })).toBe(NO_PICTURES)
    expect(Date.now() - deaf).toBeLessThan(1_000)
    const params: Array<Record<string, unknown>> = []
    await readEmailPictures(place, ask, { fetch: async (_query, given) => (params.push(given), {}) })
    // W90d4 (WQ183): an ask with no session or pass types sends both as none.
    expect(params).toEqual([{ products: ['p1'], events: ['e1'], plans: ['plan1'], serviceTypes: [], passTypes: [], giftCard: true }])
  })
})

// Brief W90d4 item 3 (WQ183): a session's card shows its session type's first image and a pass's its pass type's.
describe("W90d4 (WQ183): a session's and a pass's pictures in the same read", () => {
  it('asks for published session and pass types by id, each its first image; an ask of those alone is read, of nothing is not', async () => {
    expect(EMAIL_PICTURES_QUERY).toContain('*[_type == "serviceType" && !(_id in path("drafts.**")) && _id in $serviceTypes]')
    expect(EMAIL_PICTURES_QUERY).toContain('*[_type == "sessionPassType" && !(_id in path("drafts.**")) && _id in $passTypes]')
    const params: Array<Record<string, unknown>> = []
    const only = { products: [], events: [], plans: [], serviceTypes: ['service-contrast'], passTypes: ['five-pass'], giftCard: false }
    await readEmailPictures(place, only, { fetch: async (_query, given) => (params.push(given), {}) })
    expect(params).toEqual([only])
    await readEmailPictures(place, { ...only, serviceTypes: [], passTypes: [] }, { fetch: async (_query, given) => (params.push(given), {}) })
    expect(params).toHaveLength(1)
  })

  it("each is its own plain picture, by its id, with the editor's words; one Sanity answers wrongly is none", () => {
    const answer = picturesFrom(place, {
      serviceTypes: [{ id: 'service-contrast', first: picture(REF, 'The sauna, lit') }, { id: 'service-bad', first: { kind: 'image', image: picture(REF) } }],
      passTypes: [{ id: 'five-pass', first: picture(REF, '') }, { id: 'ten-pass', first: null }],
    })
    const src = 'https://cdn.sanity.io/images/qx4gqx7t/production/4980ec79816b34b2e2b57192a9afba61756b37ff-864x1080.jpg?w=192&h=240&fm=jpg&q=80&fit=crop'
    expect([...answer.serviceTypes]).toEqual([['service-contrast', { src, alt: 'The sauna, lit' }]])
    expect([...answer.passTypes]).toEqual([['five-pass', { src, alt: '' }]])
    expect([NO_PICTURES.serviceTypes.size, NO_PICTURES.passTypes.size]).toEqual([0, 0])
  })

  it("the confirmation asks for its session's and pass's types, and their cards show what comes back (alt: the editor's, else the card's title); none is the box", () => {
    const pass = PASS_ORDER.order as OrderView
    const guest = GUEST_ORDER.order as OrderView
    expect([confirmationPictureAsk(pass).passTypes, confirmationPictureAsk(guest).serviceTypes]).toEqual([['pass-core-5'], ['service-contrast']])
    const links = { site: 'https://paddock.test', viewOrderUrl: 'https://paddock.test/o', receiptUrl: 'https://paddock.test/r', helpUrl: null }
    const shown = { src: 'https://cdn.sanity.io/images/x.jpg', alt: '' }
    const pictures = { ...NO_PICTURES, serviceTypes: new Map([['service-contrast', { ...shown, alt: 'The sauna, lit' }]]), passTypes: new Map([['pass-core-5', shown]]) }
    const passCard = orderConfirmationProps(pass, { orderNumber: 'PAD-1' }, links, pictures).cards.find((card) => card.title === 'Core - 5 Session Pass')
    const sessionCard = orderConfirmationProps(guest, { orderNumber: 'PAD-1' }, links, pictures).cards.find((card) => card.title === 'Contrast Therapy')
    expect([passCard?.picture, sessionCard?.picture]).toEqual([{ ...shown, alt: 'Core - 5 Session Pass' }, { ...shown, alt: 'The sauna, lit' }])
    const plain = orderConfirmationProps(pass, { orderNumber: 'PAD-1' }, links, NO_PICTURES).cards.find((card) => card.title === 'Core - 5 Session Pass')
    expect(plain?.picture).toBeUndefined()
  })
})
