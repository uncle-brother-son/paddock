// W90a (W89b report, "What W90a must know"): a date of birth is typed DD/MM/YYYY and sent "YYYY-MM-DD". Only the
// shape is turned round here: whether the date is real, and 18 or over, is the Worker's to say (the checkout quote's
// `fields`), so the page and the server can't disagree about it.

const TYPED = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/
const SENT = /^(\d{4})-(\d{2})-(\d{2})$/

/** The schema's longest date (contracts/bag.ts: `dateOfBirth` is at most 10 characters). */
export const DATE_LENGTH = 10

/**
 * A date as typed ("07/03/1990", "7/3/1990") as the Worker takes it ("1990-03-07"). Anything else goes as typed (cut
 * to the schema's 10 characters), so the Worker's quote names it ("Enter a date of birth as DD/MM/YYYY.") rather
 * than the page guessing; nothing typed is null.
 */
export function sentDate(typed: string): string | null {
  const text = typed.trim()
  if (text === '') return null
  const parts = TYPED.exec(text)
  if (!parts) return text.slice(0, DATE_LENGTH)
  const [, day = '', month = '', year = ''] = parts
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
}

/** A date the Worker holds ("1990-03-07") as the field shows it: "07/03/1990". Anything else as it is. */
export function typedDate(sent: string): string {
  const parts = SENT.exec(sent)
  if (!parts) return sent
  const [, year = '', month = '', day = ''] = parts
  return `${day}/${month}/${year}`
}
