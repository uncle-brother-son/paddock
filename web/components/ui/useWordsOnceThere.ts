'use client'

import { useEffect, useState } from 'react'

/**
 * How long an element a screen reader listens to is in the page, empty, before its words are put into it (thousandths
 * of a second). A screen reader has to have met the element first; with less than this Safari and VoiceOver did not
 * read the words every time (the figure React Aria's live announcer waits, for that reason).
 */
export const THERE_FIRST = 100

/**
 * W92z2 (the W92z audit's N-screens 5): the words of an element a screen reader listens to that would otherwise come
 * into the page together with them (a page's "Loading your bookings"): nothing at first, then `words` once the element
 * has been there a moment. Words put into an element a screen reader already knows are read out; an element made with
 * its words in it is often skipped. Such words are for a screen reader only, so nothing of this is seen; and a page
 * read quicker than the moment says nothing, as there is nothing to wait for.
 */
export function useWordsOnceThere(words: string): string {
  const [there, setThere] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setThere(true), THERE_FIRST)
    return () => window.clearTimeout(timer)
  }, [])
  return there ? words : ''
}
