'use client'

import { useEffect } from 'react'

/** Keys that are held with another key or with a click, and say nothing by themselves of how the visitor gets about. */
const HELD_KEYS = ['Shift', 'Control', 'Alt', 'Meta']

/** The kinds of <input> that are pressed or picked from, not typed into. */
const NOT_TYPED_INTO = ['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']

/** Whether a key went to something that is typed into: a field's words, a longer text, anything set to be edited. */
function typedInto(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true
  if (target instanceof HTMLInputElement) return !NOT_TYPED_INTO.includes(target.type)
  return target instanceof HTMLElement && target.isContentEditable
}

/**
 * Notes on <html> what the visitor last used: `data-input="key"` after a key, `data-input="pointer"` after a mouse, a
 * finger or a pen (W74c; WQ12 as Wayne made it plain on 25 Nov). The focus ring is drawn only when it was not a
 * pointer (the ring's rule and the `has-keyboard-focus` variant in app/globals.css), so choosing from the Shop's ALL
 * or SORT with the mouse leaves no ring, and tabbing to them shows it.
 *
 * It draws nothing. Until it has run, and with no script at all, there is no note and the ring is the browser's own
 * `:focus-visible`. A screen reader's own press comes as a click with neither a key nor a pointer: the note stays as
 * it was.
 *
 * W92z2 (the W92z audit's M-a11y 6): a field shows the ring too, so a key typed into a field no longer counts as the
 * keyboard, but for Tab. Typing into a field that was clicked (or tapped, on a phone) is writing, not getting about by
 * keyboard, and must bring no ring; someone who came to the field by Tab already has the note "key".
 */
export function InputKind() {
  useEffect(() => {
    const root = document.documentElement
    const key = (event: KeyboardEvent) => {
      if (HELD_KEYS.includes(event.key)) return
      if (event.key !== 'Tab' && typedInto(event.target)) return
      root.dataset.input = 'key'
    }
    const pointer = () => {
      root.dataset.input = 'pointer'
    }
    // Before anything else hears them, so the note is right by the time focus moves.
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointerdown', pointer, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointerdown', pointer, true)
      delete root.dataset.input
    }
  }, [])
  return null
}
