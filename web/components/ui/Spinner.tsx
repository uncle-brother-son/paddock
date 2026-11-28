import type { ReactNode } from 'react'

// The loading ring (WQ109, Wayne's choice A6, 28 Nov; not in Figma yet): what a button shows in place of its arrow or
// its label while what it sends is on its way. One component for every button that waits on an answer (the sign-in
// popup's now; the bag's and the checkout's later).

/**
 * A 14px ring, 1px line: a faint full track (about 20%) with a bright quarter, both in the colour of the words where it
 * sits (`currentColor`: Text/Primary on an arrow or a link, the button's own words' colour on a filled button, so it
 * follows every theme and stays seen). It turns steadily, every 0.8 s, and every 2.4 s with reduced motion (the
 * `spinner-turn` utility, app/globals.css; never stopped, as it says something is still happening). It is decoration:
 * a screen reader is told by the button (`aria-busy`) and by `BusyNote`.
 */
export function Spinner({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" focusable="false" width="14" height="14" viewBox="0 0 14 14" fill="none" data-spinner="" className={`spinner-turn block shrink-0 ${className ?? ''}`}>
      <circle cx="7" cy="7" r="6.5" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1" />
      <path d="M7 0.5A6.5 6.5 0 0 1 13.5 7" stroke="currentColor" strokeWidth="1" />
    </svg>
  )
}

/**
 * The ring over a button's own content, which stays in its place unseen (so the button keeps its size and its name
 * for a screen reader): put the content in `children`. Its wrapper must lay the content out as the button does
 * without the ring, or the button changes height: a flex box in a flex button (its label stays trimmed to its
 * capitals, as a flex item), and `inline` text in a text button whose own text style trims it (a link's words).
 */
export function SpinnerOver({ children, inline = false }: { children: ReactNode; inline?: boolean }) {
  return (
    <>
      <span className={inline ? 'opacity-0' : 'flex opacity-0'}>{children}</span>
      <span data-spinner-over="" className="absolute inset-0 flex items-center justify-center">
        <Spinner />
      </span>
    </>
  )
}

/**
 * What is on its way, for a screen reader: a polite live region that is always in the page and says `words` once,
 * when `busy` begins (a button's own content changing is not reliably read out).
 */
export function BusyNote({ busy, words }: { busy: boolean; words: string }) {
  return (
    <span aria-live="polite" data-busy-note="" className="sr-only">
      {busy ? words : ''}
    </span>
  )
}
