import { describe, expect, it } from 'vitest'
import { maskedAddress } from './masked-address'

// Brief W92z2 (the W92z audit's N-emails 4; Wayne, 14 Dec 2026): the new address as the notice of a changed email shows
// it to the old inbox: the first character, three stars, the whole domain.

describe('W92z2 (N-emails 4): maskedAddress', () => {
  it('the first character of the name, three stars, the whole domain (the spaces round it left off)', () => {
    expect(maskedAddress('sam@example.com')).toBe('s***@example.com')
    expect(maskedAddress('  Bob.New+tag@Mail.Example.co.uk ')).toBe('B***@Mail.Example.co.uk')
  })

  it('three stars whatever the length: a one-character name and a long one look the same', () => {
    expect(maskedAddress('a@example.com')).toBe('a***@example.com')
    expect(maskedAddress('a-very-long-name-indeed@example.com')).toBe('a***@example.com')
  })

  it('the last @ is the address’s own; a first character that is more than one unit of text is kept whole', () => {
    expect(maskedAddress('"odd@name"@example.com')).toBe('"***@example.com')
    expect(maskedAddress('\u{1F600}smile@example.com')).toBe('\u{1F600}***@example.com')
  })

  it('what isn’t an address shows nothing of itself, and nothing throws', () => {
    const odd: unknown[] = ['', '   ', 'no-at-sign', '@example.com', 'sam@', '@', 'sam@exa mple.com', 'sam@example.com\nBcc: x@example.com', null, undefined, 42, {}, ['sam@example.com'], Symbol('sam@example.com')]
    for (const one of odd) expect(maskedAddress(one)).toBe('***')
  })
})
