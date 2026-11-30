'use client'

import { useEffect, useId, useRef, useState } from 'react'

import { Icon } from '@/components/brand/Icon'

type InfoNoteProps = {
  /** The button's name, for a screen reader: "About email". */
  name: string
  /** What it says when open. */
  words: string
  /** Where it sits; it must make it a positioned box (`absolute ...`); left out, `relative`. */
  className?: string
}

/**
 * W90a2 (the lead's call; the words are the lead's, Wayne approves them on the preview): the ⓘ at a field's right (Figma
 * Input's "Show Icon", 948:9227, and the card's Security code), which says why the field is asked. Figma draws the icon
 * alone, with no popover: this one is the smallest that works, a few words in Copy 12 on Surface/Secondary in
 * Text/Secondary, 4px corners, above the icon at its right edge.
 *
 * A press (or Enter or Space) opens and closes it; a mouse over it shows it while there; Escape, a press anywhere else,
 * or the mouse leaving closes it. It is a button that says whether it is open (`aria-expanded`), and the words follow it
 * in the page, so a screen reader reads them next. Nothing in it takes focus.
 */
export function InfoNote({ name, words, className }: InfoNoteProps) {
  const [pressed, setPressed] = useState(false)
  const [hovered, setHovered] = useState(false)
  const id = useId()
  const box = useRef<HTMLSpanElement>(null)
  const open = pressed || hovered

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setPressed(false)
      setHovered(false)
    }
    // A press anywhere else closes it, however it was opened.
    const onPointer = (event: PointerEvent) => {
      if (!box.current || !(event.target instanceof Node) || box.current.contains(event.target)) return
      setPressed(false)
      setHovered(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer)
    }
  }, [open])

  return (
    <span
      ref={box}
      data-info-note=""
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setHovered(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') setHovered(false)
      }}
      // Placed by its field (`absolute` beside the field's words); on its own it is `relative`, so its words sit above it.
      className={`flex items-center justify-center ${className ?? 'relative'}`}
    >
      <button type="button" aria-label={name} aria-expanded={open} aria-controls={id} onClick={() => setPressed((now) => !now)} className="flex size-full items-center justify-center text-text-muted-primary">
        <Icon name="info" />
      </button>
      <span
        id={id}
        hidden={!open}
        data-info-note-words=""
        className="absolute right-0 bottom-full z-10 mb-8 w-max max-w-[15rem] rounded-s bg-surface-secondary p-12 text-copy-12 text-text-secondary"
      >
        {words}
      </span>
    </span>
  )
}
