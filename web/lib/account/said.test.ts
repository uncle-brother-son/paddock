import { describe, expect, it } from 'vitest'

import { saidWithoutDots } from './words'

// W92z2 (the W92z audit's N-screens 6): a press named with a card's dots ("Update card (••••1234)") was read out dot by
// dot, or with nothing where the dots are. Its name for a screen reader says "ending 1234"; the words drawn don't change.

describe('a press named with a card’s dots is said in words (W92z2, N-screens 6)', () => {
  it('"Update card (••••1234)" is said "Update card ending 1234"', () => {
    expect(saidWithoutDots('Update card (••••1234)')).toBe('Update card ending 1234')
    expect(saidWithoutDots('Update card (••••4444)')).toBe('Update card ending 4444')
  })

  it('words with no card’s dots have no other name: null', () => {
    for (const words of ['Update card', 'Add card', 'Cancel membership', 'Replace card', '']) expect(saidWithoutDots(words)).toBeNull()
  })
})
