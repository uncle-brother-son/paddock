import { afterEach, describe, expect, it, vi } from 'vitest'

import { reads } from '@/lib/sanity/read'
import answers from '@/lib/sanity/sample-answers.json'
import { eventCardsSchema } from '@/lib/sanity/schemas'
import { CARD_RATIO, cardPictures } from '@/lib/shop/cards'

// W90d3 (WQ180): the picture a guest's waiver page shows in its booking card: an event's first gallery picture, asked
// of the site's server by the event's Sanity id alone. Sanity is stood in for by the sample its own engine made
// (lib/sanity/sample-answers.json: the Solstice event, `event-1`, whose gallery holds one picture), answering by the
// query it is sent, so the action's own read, schema and cut are the real ones.

const fetched = vi.hoisted(() => vi.fn())
vi.mock('@sanity/client', () => ({ createClient: () => ({ fetch: fetched }) }))

const { readEventPicture, readSessionPicture } = await import('./actions')
const { readOrderPictures } = await import('../checkout/confirmation/actions')

/** Sanity, answering the one read the picture needs. */
const sanity = (eventCards: unknown = answers.eventCards) => {
  fetched.mockImplementation(async (query: string) => {
    if (query === reads.eventCards.query) return eventCards
    throw new Error(`A read the booking card's picture should not make: ${query.slice(0, 60)}`)
  })
}

afterEach(() => {
  fetched.mockReset()
})

describe("an event's picture for the waiver page's booking card", () => {
  it("is the event's first gallery picture as a card draws it: 4 by 5, with its widths", async () => {
    sanity()
    const { picture } = await readEventPicture('event-1')
    const [solstice] = eventCardsSchema.parse(answers.eventCards)
    expect(picture).not.toBeNull()
    expect(picture).toEqual(cardPictures(solstice!.gallery).picture)
    expect(picture?.src).toMatch(/^https:\/\/cdn\.sanity\.io\/images\//)
    expect(picture?.srcSet.split(', ').length).toBeGreaterThan(1)
    expect((picture?.width ?? 0) / (picture?.height ?? 1)).toBeCloseTo(CARD_RATIO, 2)
  })

  it('is the picture the confirmation shows for the same event', async () => {
    sanity()
    const confirmation = await readOrderPictures({ products: [], events: ['event-1'] })
    expect((await readEventPicture('event-1')).picture).toEqual(confirmation.events['event-1']?.picture)
  })

  it('asks Sanity one thing, the published events, and tells it nothing', async () => {
    sanity()
    await readEventPicture('event-1')
    expect(fetched.mock.calls).toEqual([[reads.eventCards.query, {}]])
  })

  it('an event that is not among them, or whose gallery is empty: none', async () => {
    sanity()
    expect(await readEventPicture('event-2')).toEqual({ picture: null })
    sanity([{ ...answers.eventCards[0], gallery: [] }])
    expect(await readEventPicture('event-1')).toEqual({ picture: null })
  })

  it('what is not a Sanity id never reaches Sanity', async () => {
    sanity()
    for (const id of ['', ' ', 'event 1', '../event-1', 'event-1?x=1', '*[_type == "event"]', 'e'.repeat(101), null, undefined, 7, { id: 'event-1' }]) {
      expect(await readEventPicture(id as string), JSON.stringify(id)).toEqual({ picture: null })
    }
    expect(fetched).not.toHaveBeenCalled()
  })

  it('Sanity failing, or answering what the site cannot read: none, and nothing thrown', async () => {
    fetched.mockRejectedValue(new Error('Sanity is down'))
    expect(await readEventPicture('event-1')).toEqual({ picture: null })
    sanity([{ id: 'event-1', name: 'Solstice' }])
    expect(await readEventPicture('event-1')).toEqual({ picture: null })
  })
})

// W90d4 (WQ183): a session's picture for the same card: its session type's first Sanity image, by the session type's
// Sanity id alone, the picture the confirmation shows for the same session (the sample: `service-contrast` has one,
// `service-private-120` none).
describe("a session's picture for the waiver page's booking card (W90d4, WQ183)", () => {
  const sessionSanity = (serviceTypePictures: unknown = answers.serviceTypePictures) => {
    fetched.mockImplementation(async (query: string) => {
      if (query === reads.serviceTypePictures.query) return serviceTypePictures
      throw new Error(`A read the booking card's picture should not make: ${query.slice(0, 60)}`)
    })
  }

  it("is its session type's first image as a card draws it, and the picture the confirmation shows for the same session", async () => {
    sessionSanity()
    const { picture } = await readSessionPicture('service-contrast')
    expect(picture?.src).toMatch(/^https:\/\/cdn\.sanity\.io\/images\//)
    expect(picture?.alt).toBe('The sauna, lit')
    expect((picture?.width ?? 0) / (picture?.height ?? 1)).toBeCloseTo(CARD_RATIO, 2)
    const confirmation = await readOrderPictures({ products: [], events: [], serviceTypes: ['service-contrast'], passTypes: [], plans: [] })
    expect(picture).toEqual(confirmation.serviceTypes?.['service-contrast']?.picture)
  })

  it("W126: a membership's picture on the confirmation is its plan's first image, read from the plans alone; Sanity failing is none", async () => {
    const ask = { products: [], events: [], serviceTypes: [], passTypes: [], plans: ['plan-foal-core', 'plan-champion-core', '../no'] }
    fetched.mockResolvedValue(answers.planPictures)
    const { plans } = await readOrderPictures(ask)
    expect(Object.keys(plans ?? {}).sort()).toEqual(['plan-champion-core', 'plan-foal-core'])
    expect([plans?.['plan-foal-core']?.picture?.alt, plans?.['plan-champion-core']?.picture]).toEqual(['A foal by a Land Rover', null])
    expect(fetched.mock.calls).toEqual([[reads.planPictures.query, {}]])
    fetched.mockRejectedValue(new Error('Sanity is down'))
    expect((await readOrderPictures(ask)).plans).toEqual({})
  })

  it('asks Sanity one thing, the published session types, and tells it nothing', async () => {
    sessionSanity()
    await readSessionPicture('service-contrast')
    expect(fetched.mock.calls).toEqual([[reads.serviceTypePictures.query, {}]])
  })

  it('a session type with no picture, or not among them: none; what is not a Sanity id never reaches Sanity; Sanity failing: none, nothing thrown', async () => {
    sessionSanity()
    expect(await readSessionPicture('service-private-120')).toEqual({ picture: null })
    expect(await readSessionPicture('service-gone')).toEqual({ picture: null })
    fetched.mockClear()
    for (const id of ['', 'service contrast', '../service-contrast', 's'.repeat(101), null, 7]) {
      expect(await readSessionPicture(id as string), JSON.stringify(id)).toEqual({ picture: null })
    }
    expect(fetched).not.toHaveBeenCalled()
    fetched.mockRejectedValue(new Error('Sanity is down'))
    expect(await readSessionPicture('service-contrast')).toEqual({ picture: null })
  })
})
