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

// W90d2 (WQ177): the field formats as it is typed, as the card's expiry does: `01011980` shows `01/01/1980`. Digits
// only, the two slashes added by the field. Still only the shape: nothing here says whether the date is real.

/** A whole date pasted with something between its parts ("1/1/1980", "01-01-1980", "01 / 01 / 1980"). */
const PASTED = /^\D*(\d{1,2})\D+(\d{1,2})\D+(\d{1,4})\D*$/
/** What can be typed between a day, a month and a year. */
const SEPARATOR = /^[/.\-\s]$/

const digitsOf = (text: string): string => text.replace(/\D/g, '')

/** Up to eight digits as the field shows them: the day, the month, the year, with a slash after each part that is whole. */
function withSlashes(digits: string): string {
  const day = digits.slice(0, 2)
  const month = digits.slice(2, 4)
  const year = digits.slice(4, 8)
  return `${day}${day.length === 2 ? '/' : ''}${month}${month.length === 2 ? '/' : ''}${year}`
}

/** What a change took out of the field and what it put in: what lies between the parts the two share at each end. */
function changeOf(next: string, previous: string): { removed: string; inserted: string } {
  let start = 0
  while (start < next.length && start < previous.length && next[start] === previous[start]) start += 1
  let end = 0
  while (end < next.length - start && end < previous.length - start && next[next.length - 1 - end] === previous[previous.length - 1 - end]) end += 1
  return { removed: previous.slice(start, previous.length - end), inserted: next.slice(start, next.length - end) }
}

/**
 * What the date of birth field shows after a change: `next` is what the browser now holds, `previous` what the field
 * showed before it. Never more than DD/MM/YYYY's ten characters.
 *  - Digits only, with a slash at once after a whole day and a whole month: "01" shows "01/", `01011980` "01/01/1980".
 *  - Backspace over the slash at the end takes the digit before it too ("01/" becomes "0"): the slash alone would
 *    come straight back.
 *  - A separator typed after one digit of a day or a month fills it out ("1" then "/" is "01/"), as the card's expiry
 *    does; a nought alone is no day, and is left.
 *  - More than one character at once is a paste or the browser's own fill: a whole date with separators has its day
 *    and month filled out ("1/1/1980"), and a date as the browser keeps one ("1980-01-01") is turned round.
 *  - Anything else keeps the digits in their order: one deleted or typed in the middle moves the rest along.
 *
 * W90d3: `forward` says the change was a Forward Delete (the browser's own word for it, DateOfBirthInput). A slash
 * it takes out comes straight back and no digit goes with it, at the field's end too: there the change looks just
 * like Backspace's, and read as one it took the digit BEFORE the caret. The caret then goes on past the slash
 * (`caretAfter`), as Backspace's steps back over one.
 */
export function dateAsTyped(next: string, previous: string, forward = false): string {
  const { removed, inserted } = changeOf(next, previous)
  const digits = digitsOf(next)
  if (inserted.length > 1) {
    const whole = next.trim()
    if (SENT.test(whole)) return typedDate(whole)
    const parts = PASTED.exec(whole)
    if (parts) {
      const [, day = '', month = '', year = ''] = parts
      return withSlashes(`${day.padStart(2, '0')}${month.padStart(2, '0')}${year}`)
    }
  }
  if (!forward && inserted === '' && removed === '/' && next === previous.slice(0, -1)) return withSlashes(digits.slice(0, -1))
  const afterOneDigit = (digits.length === 1 || digits.length === 3) && !digits.endsWith('0')
  if (removed === '' && SEPARATOR.test(inserted) && next === `${previous}${inserted}` && afterOneDigit) return withSlashes(`${digits.slice(0, -1)}0${digits.slice(-1)}`)
  return withSlashes(digits)
}

/** How many digits lie before a place in the field's words (the caret's, in what the browser holds). */
export const digitsBefore = (text: string, place: number): number => digitsOf(text.slice(0, place)).length

/**
 * The place straight after that many digits in what the field shows: where the caret goes back to once the words are
 * drawn in their shape, so it stays with the digits it was among. Fewer digits than that: the end.
 *
 * W90d3: straight after a whole day or month that place is just before a slash, where Backspace wants it (its next
 * press takes the digit behind). `onward` (a Forward Delete) puts it just after the slash instead, where the next
 * press takes the digit ahead: so Forward Delete before a slash moves past it, and held down takes a digit a press.
 */
export function caretAfter(shown: string, digits: number, onward = false): number {
  let seen = 0
  for (let place = 0; place < shown.length; place += 1) {
    if (seen === digits) return onward && shown[place] === '/' ? place + 1 : place
    if (/\d/.test(shown[place] ?? '')) seen += 1
  }
  return shown.length
}
