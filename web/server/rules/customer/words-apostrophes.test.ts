// W92fg-fixes (the W92g report's noticed 2): every sentence the website's account is told in, from the Worker's three
// customer words files, has curly apostrophes (’), as the rest of the website's words: never a straight one.
// W92h: and the fourth, the card presses' (card-words.ts).
// W92i: and the fifth, the payment of a failed renewal's (payment-words.ts).
// W92j: and the sixth, Change email's (email-words.ts).
// W92o: and the seventh, Close my account's and the copy of their data's (close-words.ts).
import { describe, expect, it } from 'vitest'
import { CUSTOMER_MEMBERSHIP_REFUSALS } from '@/contracts/customer-account'
import { ACCOUNT_WORDS } from './account-words'
import { CUSTOMER_BOOKING_REFUSAL_WORDS, CUSTOMER_CANCEL_WORDS, CUSTOMER_EVENT_REFUSAL_WORDS } from './cancel-words'
import { CUSTOMER_CARD_WORDS } from './card-words'
import { ACCOUNT_CLOSE_WORDS, DATA_FILE_WORDS } from './close-words'
import { CUSTOMER_EMAIL_WORDS } from './email-words'
import { CUSTOMER_MEMBERSHIP_WORDS, membershipRefusalWords } from './membership-words'
import { CUSTOMER_PAYMENT_WORDS } from './payment-words'

/** Each sentence of a words object, a function's said with a sample name ("Jim"); named by its key. */
function sentencesOf(file: string, words: Readonly<Record<string, unknown>>): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const [key, value] of Object.entries(words)) {
    if (typeof value === 'string') out.push([`${file}.${key}`, value])
    else if (typeof value === 'function') out.push([`${file}.${key}('Jim')`, String((value as (name: string) => unknown)('Jim'))])
    else throw new Error(`${file}.${key}: not a sentence or a sentence maker`)
  }
  return out
}

describe("W92fg-fixes (the W92g report's noticed 2): the customer's words have curly apostrophes", () => {
  const sentences: Array<[string, string]> = [
    ...sentencesOf('ACCOUNT_WORDS', ACCOUNT_WORDS),
    ...sentencesOf('CUSTOMER_CANCEL_WORDS', CUSTOMER_CANCEL_WORDS),
    ...sentencesOf('CUSTOMER_BOOKING_REFUSAL_WORDS', CUSTOMER_BOOKING_REFUSAL_WORDS),
    ...sentencesOf('CUSTOMER_EVENT_REFUSAL_WORDS', CUSTOMER_EVENT_REFUSAL_WORDS),
    ...sentencesOf('CUSTOMER_MEMBERSHIP_WORDS', CUSTOMER_MEMBERSHIP_WORDS),
    ...sentencesOf('CUSTOMER_CARD_WORDS', CUSTOMER_CARD_WORDS),
    ...sentencesOf('CUSTOMER_PAYMENT_WORDS', CUSTOMER_PAYMENT_WORDS),
    ...sentencesOf('CUSTOMER_EMAIL_WORDS', CUSTOMER_EMAIL_WORDS),
    ...sentencesOf('ACCOUNT_CLOSE_WORDS', ACCOUNT_CLOSE_WORDS),
    ...sentencesOf('DATA_FILE_WORDS', DATA_FILE_WORDS),
    ...CUSTOMER_MEMBERSHIP_REFUSALS.flatMap((reason): Array<[string, string]> => [
      [`membershipRefusalWords(${reason}, cancel)`, membershipRefusalWords(reason, 'cancel')],
      [`membershipRefusalWords(${reason}, undo_cancel)`, membershipRefusalWords(reason, 'undo_cancel')],
    ]),
  ]

  it('every sentence of the words files is read (none skipped), and the apostrophes the words have are there', () => {
    expect(sentences.length).toBeGreaterThan(60)
    expect(sentences.filter(([, words]) => words.includes('’')).length).toBeGreaterThan(20)
  })

  it.each(sentences)('%s', (_name, words) => {
    expect(words).not.toContain("'")
  })
})
