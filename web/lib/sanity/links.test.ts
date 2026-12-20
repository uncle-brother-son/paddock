import { describe, expect, it } from 'vitest'

import answers from './sample-answers.json'
import { BOOK_ADDRESS, BOOK_PRIVATE_ADDRESS, bookViewFrom, bookViewOf, isBookAddress, linkHref } from './links'
import { linkSchema } from './schemas'

// Brief W132, item 3 (WQ481): the view the booking panel opens on, from a link an editor made and from the address.

type Sample = { key: string; button?: { link: unknown } | null }
const linkOf = (key: string) => linkSchema.parse((answers.contentPage.modules as unknown as Sample[]).find((module) => module.key === key)?.button?.link)

describe('the booking panel\'s starting view', () => {
  it('a link to the panel with Private picked goes to /book?view=private', () => {
    expect(linkOf('bv1')).toMatchObject({ destination: 'book', bookView: 'private' })
    expect(linkHref(linkOf('bv1'))).toBe('/book?view=private')
    expect(BOOK_PRIVATE_ADDRESS).toBe('/book?view=private')
  })

  it('with Public picked, or nothing (every link made before the field), it goes to /book', () => {
    expect(linkOf('bv2')).not.toHaveProperty('bookView')
    expect(linkHref(linkOf('bv2'))).toBe(BOOK_ADDRESS)
    expect(linkHref({ destination: 'book', document: null, url: null, sectionId: null })).toBe(BOOK_ADDRESS)
  })

  it('a Private left over from before the link was moved somewhere else is left behind', () => {
    expect(linkOf('bv3')).not.toHaveProperty('bookView')
    expect(linkHref(linkOf('bv3'))).toBe('/shop')
  })

  it('the address says the view: private, and anything else is Public', () => {
    expect(bookViewOf('/book?view=private')).toBe('private')
    expect(bookViewOf('/book?date=2026-12-24&view=private#top')).toBe('private')
    for (const address of ['/book', '/book?view=public', '/book?view=', '/book?view=Private', '/book?view=everything', '/book#view=private', '/book?type=private']) expect(bookViewOf(address), address).toBe('public')
    for (const asked of [null, undefined, '', 'both', ['private'], 1]) expect(bookViewFrom(asked)).toBe('public')
    expect(isBookAddress(BOOK_PRIVATE_ADDRESS)).toBe(true)
  })
})
