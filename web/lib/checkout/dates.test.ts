import { describe, expect, it } from 'vitest'

import { caretAfter, DATE_LENGTH, dateAsTyped, digitsBefore, sentDate } from './dates'

// W90d2 item 6 (WQ177): the date of birth field formats as it is typed, as the card's expiry does: `01011980` shows
// `01/01/1980`. Only the shape: whether the date is real, and 18 or over, is still the Worker's to say.

/** Keys pressed one after another with the caret at the end, each going through the field as the page puts it. */
const keys = (pressed: string, from = ''): string[] => {
  const shown: string[] = []
  let value = from
  for (const key of pressed) {
    value = dateAsTyped(value + key, value)
    shown.push(value)
  }
  return shown
}

/** The last of them: what the field shows once they are all pressed. */
const typed = (pressed: string, from = ''): string => keys(pressed, from).at(-1) ?? from

/** Backspace with the caret at the end, as many times as asked. */
const backspaces = (from: string, times: number): string[] => {
  const shown: string[] = []
  let value = from
  for (let press = 0; press < times; press += 1) {
    value = dateAsTyped(value.slice(0, -1), value)
    shown.push(value)
  }
  return shown
}

describe('a date of birth as it is typed (WQ177)', () => {
  it('typed digit by digit: a slash is added at once when the day, and the month, is whole', () => {
    expect(keys('01011980')).toEqual(['0', '01/', '01/0', '01/01/', '01/01/1', '01/01/19', '01/01/198', '01/01/1980'])
    expect(typed('25121999')).toBe('25/12/1999')
  })

  it('pasted whole, digits only: the same', () => {
    expect(dateAsTyped('01011980', '')).toBe('01/01/1980')
    expect(dateAsTyped('2512', '')).toBe('25/12/')
  })

  it('backspace works, through both slashes, down to nothing: a slash at the end goes with the digit before it', () => {
    expect(backspaces('01/01/1980', 8)).toEqual(['01/01/198', '01/01/19', '01/01/1', '01/01/', '01/0', '01/', '0', ''])
    // And once empty it stays empty.
    expect(dateAsTyped('', '')).toBe('')
  })

  it('a separator typed after one digit of a day or a month fills it out, as the card’s expiry does', () => {
    expect(keys('1/1/1980')).toEqual(['1', '01/', '01/1', '01/01/', '01/01/1', '01/01/19', '01/01/198', '01/01/1980'])
    expect(typed('7/3/1990')).toBe('07/03/1990')
    expect(typed('7.3.1990')).toBe('07/03/1990')
    expect(typed('7-3-1990')).toBe('07/03/1990')
    expect(typed('7 3 1990')).toBe('07/03/1990')
    // The slash the field has already added can be typed too: it is there once.
    expect(typed('01/01/1980')).toBe('01/01/1980')
  })

  it('a separator anywhere else adds nothing: with nothing typed, after a nought, after a whole part, in the year', () => {
    expect(typed('/')).toBe('')
    expect(typed('0/')).toBe('0')
    expect(typed('01//')).toBe('01/')
    expect(typed('01/01/1/')).toBe('01/01/1')
    expect(typed('01/01/1980/')).toBe('01/01/1980')
  })

  it('a whole date pasted with separators is put in the field’s shape, its day and month filled out', () => {
    for (const pasted of ['1/1/1980', '1.1.1980', '01-01-1980', '01 / 01 / 1980', ' 01/01/1980 ', '1 1 1980']) expect([pasted, dateAsTyped(pasted, '')]).toEqual([pasted, '01/01/1980'])
    expect(dateAsTyped(' 7/3/1990 ', '')).toBe('07/03/1990')
    // Over what was there before (the whole field chosen, then pasted over).
    expect(dateAsTyped('1/1/1980', '25/12/1999')).toBe('01/01/1980')
    // A year not yet whole is left as it came: the Worker names it.
    expect(dateAsTyped('1/1/80', '')).toBe('01/01/80')
  })

  it('a date the browser fills in itself ("1980-01-01") is turned round', () => {
    expect(dateAsTyped('1980-01-01', '')).toBe('01/01/1980')
    expect(dateAsTyped('1980-01-01', '25/12/1999')).toBe('01/01/1980')
    expect(dateAsTyped(' 1990-03-07 ', '')).toBe('07/03/1990')
  })

  it('a change in the middle keeps the digits in their order', () => {
    // The day's second digit deleted, then another typed in its place.
    expect(dateAsTyped('0/01/1980', '01/01/1980')).toBe('00/11/980')
    expect(dateAsTyped('020/11/980', '00/11/980')).toBe('02/01/1980')
    // The day chosen and typed over, a key at a time: never filled out with a nought (that is a paste's).
    expect(dateAsTyped('2/01/1980', '01/01/1980')).toBe('20/11/980')
    expect(dateAsTyped('250/11/980', '20/11/980')).toBe('25/01/1980')
    // The day's first digit deleted: the nought is not put back.
    expect(dateAsTyped('1/01/1980', '01/01/1980')).toBe('10/11/980')
    // A slash deleted in the middle changes nothing.
    expect(dateAsTyped('0101/1980', '01/01/1980')).toBe('01/01/1980')
    // A digit typed in the middle of a whole date moves the rest along; there are never more than eight.
    expect(dateAsTyped('051/01/1980', '01/01/1980')).toBe('05/10/1198')
  })

  it('takes digits only: a letter typed or pasted is left out', () => {
    expect(typed('a')).toBe('')
    expect(typed('0a1b')).toBe('01/')
    expect(dateAsTyped('01/x', '01/')).toBe('01/')
    expect(dateAsTyped('first of May', '')).toBe('')
    expect(dateAsTyped('o1o11980', '')).toBe('11/19/80')
  })

  it('never shows more than the ten characters of DD/MM/YYYY, whatever is typed or pasted', () => {
    expect(DATE_LENGTH).toBe(10)
    expect(typed('010119801234')).toBe('01/01/1980')
    expect(dateAsTyped('0101198012345678', '')).toBe('01/01/1980')
    const samples = ['', '1', '0', '12', '123', '01/01/1980', '99999999999', '1/2/3/4/5/6', '1980-01-01', '1980-01-011', '31.12.19999', 'a1b2c3d4e5f6g7h8i9', '////', '01 / 01 / 1980 and more']
    for (const next of samples) {
      for (const previous of ['', '0', '01/', '01/0', '01/01/', '01/01/1980']) {
        const shown = dateAsTyped(next, previous)
        expect([next, previous, shown.length <= DATE_LENGTH, /^\d{0,2}(\/\d{0,2}(\/\d{0,4})?)?$/.test(shown)]).toEqual([next, previous, true, true])
      }
    }
  })

  it('is sent as before: turned round once whole, as typed until then (the Worker names it)', () => {
    expect(sentDate(typed('01011980'))).toBe('1980-01-01')
    expect(sentDate(typed('7/3/1990'))).toBe('1990-03-07')
    expect(sentDate(dateAsTyped('1990-03-07', ''))).toBe('1990-03-07')
    expect(sentDate(typed('010119'))).toBe('01/01/19')
    expect(sentDate(typed('01'))).toBe('01/')
    expect(sentDate(typed(''))).toBeNull()
    // Not a real day: sent as it is, and the Worker says so.
    expect(sentDate(typed('31021990'))).toBe('1990-02-31')
  })
})

describe('the caret stays with the digits it was among (WQ177)', () => {
  it('counts the digits before a place in what the browser holds', () => {
    expect(digitsBefore('051/01/1980', 2)).toBe(2)
    expect(digitsBefore('0101/1980', 2)).toBe(2)
    expect(digitsBefore('01/01/1980', 3)).toBe(2)
    expect(digitsBefore('01/01/1980', 0)).toBe(0)
    expect(digitsBefore('01/01/1980', 99)).toBe(8)
  })

  it('and finds the place straight after that many digits in what the field shows', () => {
    expect(caretAfter('05/10/1198', 2)).toBe(2)
    expect(caretAfter('05/31/0119', 3)).toBe(4)
    expect(caretAfter('01/01/1980', 0)).toBe(0)
    expect(caretAfter('01/01/1980', 8)).toBe(10)
    expect(caretAfter('', 0)).toBe(0)
    // Fewer digits than were counted (the ninth was dropped): the end.
    expect(caretAfter('01/', 5)).toBe(3)
  })
})
