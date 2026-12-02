'use client'

import { useLayoutEffect, useRef } from 'react'

import { TextInput } from '@/components/ui/form-controls/Field'
import { caretAfter, dateAsTyped, digitsBefore } from '@/lib/checkout/dates'
import { CHECKOUT_COPY as COPY, INFO_NOTES } from '@/lib/checkout/words'

/** The browser's words for a Forward Delete: of one character (`deleteContentForward`), a word, or the rest of a line. */
const FORWARD_DELETE = /^delete\w*Forward$/

export type DateOfBirthInputProps = {
  /** As the field shows it: what is typed so far ("01/01/19"), or the account's own date, disabled. */
  value: string
  onValue: (value: string) => void
  disabled?: boolean
  /** The field's id (CheckoutNotice links to it) and the words under it, as every checkout field has them. */
  id: string
  error: string | null
}

/**
 * W90d2 (WQ177): the checkout's date of birth field, Figma's Input "Date of birth (DD/MM/YYYY)" with its ⓘ, as the
 * session's "You" and the membership offer's buyer both draw it. It formats as it is typed, as the card's expiry does:
 * digits only, with the two slashes added by the field (`01011980` shows `01/01/1980`), and Backspace goes back
 * through them (lib/checkout/dates.ts, `dateAsTyped`). Nothing about how it looks changes, and whether the date is
 * real, and 18 or over, is still the Worker's to say.
 *
 * The caret stays with the digits it was among: a browser puts it at the end whenever a field's words are written by
 * script, which would throw it there each time a digit in the middle was corrected.
 *
 * It has no `maxLength`: what it shows is never more than DD/MM/YYYY's ten characters (`dateAsTyped`), and a browser
 * cuts a paste to a `maxLength` before the page sees it, so "01 / 01 / 1980" pasted would lose its year.
 *
 * W90d3: Forward Delete just before a slash goes on past it, as Backspace steps back over one: nothing is taken, and
 * the next press takes the digit after the slash (it did nothing at all there, and at the field's end took the digit
 * before the caret). What the browser holds after a Forward Delete and after a Backspace can be the very same words
 * with the caret in the same place, so the page goes by the browser's own word for the change (`inputType`).
 */
export function DateOfBirthInput({ value, onValue, disabled = false, id, error }: DateOfBirthInputProps) {
  const field = useRef<HTMLInputElement>(null)
  /** Where the caret goes once the words just asked for are drawn: after this many of their digits (`onward`: and past a slash there). */
  const caret = useRef<{ shown: string; digits: number; onward: boolean } | null>(null)
  /** The change now arriving is a Forward Delete: said by the browser's `input` event, which is heard before the field's new words are read. */
  const forward = useRef(false)

  useLayoutEffect(() => {
    const asked = caret.current
    caret.current = null
    const input = field.current
    // Only for the words it was asked for, in the field being typed in: anything else leaves the caret where it is.
    if (!asked || !input || asked.shown !== value || document.activeElement !== input) return
    const place = caretAfter(value, asked.digits, asked.onward)
    input.setSelectionRange(place, place)
  })

  const typed = (next: string) => {
    const input = field.current
    const onward = forward.current
    forward.current = false
    const shown = dateAsTyped(next, value, onward)
    // A caret in the middle of what the browser holds stays with its digits; one at the end stays at the end.
    const place = input?.selectionStart ?? next.length
    const digits = place < next.length ? digitsBefore(next, place) : null
    if (shown !== value) {
      caret.current = digits === null ? null : { shown, digits, onward }
      onValue(shown)
      return
    }
    // What the field shows doesn't change (a letter typed, a slash deleted in the middle), so nothing is drawn again:
    // the field is put back as it was here, with its caret (a browser leaves it at the end, which is where a Forward
    // Delete before the slash at the field's end wants it).
    if (!input || input.value === shown) return
    input.value = shown
    if (digits === null || document.activeElement !== input) return
    const back = caretAfter(shown, digits, onward)
    input.setSelectionRange(back, back)
  }

  return (
    <TextInput
      ref={field}
      label={COPY.dateOfBirth}
      inputMode="numeric"
      autoComplete="bday"
      icon="info"
      iconNote={INFO_NOTES.dateOfBirth}
      value={value}
      onValue={typed}
      onInput={(event) => {
        const native = event.nativeEvent
        forward.current = 'inputType' in native && FORWARD_DELETE.test(String(native.inputType))
      }}
      disabled={disabled}
      id={id}
      error={error}
    />
  )
}
