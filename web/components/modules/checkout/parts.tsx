import type { ReactNode } from 'react'

// W90a: the small pieces every checkout section shares, as Figma draws them in 05 Modules > Checkout.

/** A section's title (Figma "SectionTitle"): Label 12, Text/Primary. A real heading, so the page can be found by them. */
export function SectionTitle({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <h2 {...(id ? { id } : {})} className="text-label-12 text-text-primary">
      {children}
    </h2>
  )
}

/** A muted line (Figma "Note"): Copy 12, Text/Muted Primary. */
export function Note({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={`text-copy-12 text-text-muted-primary ${className ?? ''}`}>{children}</p>
}

/**
 * A press in Link 12 that does something on the page ("Remove guest", "Not you?", "Checkout as guest"): muted,
 * underlined, Text/Primary under a mouse, its press reaching 8px round it (as the bag's own, BagItem's `LINK`).
 */
export function LinkButton({ onClick, children, className, disabled = false }: { onClick: () => void; children: ReactNode; className?: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-disabled={disabled || undefined}
      className={`relative shrink-0 text-left text-link-12 whitespace-nowrap text-text-muted-primary transition-colors duration-long ease-smooth after:absolute after:-inset-8 hover:text-text-primary ${className ?? ''}`}
    >
      {children}
    </button>
  )
}

/**
 * A press inside running words that opens a popup (the Confirm ticks' "Terms & Conditions"): underlined, in the
 * words' own size, Text/Muted Primary turning Text/Primary, as TextLink is drawn. A button, not a link: it opens the
 * page's words over the checkout, and pressing it never ticks the box its words are in.
 *
 * `tightRing` (W90d6, W90d5 noticed 1; Wayne, 3 Dec, from pictures of five ways): the keyboard's ring 1px out from
 * the press, not 2px (the site's colour and width), with 2px of room before the press, so the ring runs over nothing:
 * 1px clear of the press's own letters and about 1.9px of the word before. The site's ring, 4px out with no room, ran
 * 1px over it. The Confirm ticks' presses. The waiver page's Log in keeps the site's ring (W90d5).
 *
 * `before` (W132, Wayne, 20 Dec: a full stop sits straight after its link, as in any text; it had 4px before it, for the
 * ring): what follows the press.
 * - `stop`, a full stop ("Conditions."): no room is made. The press's box reaches 2px over the stop, so the ring goes
 *   round it, as if it were the link's last letter, and runs over neither it nor the next word.
 * - `word`, a space and a word ("Event Waiver for myself"): 2px after it, as before it (W90d6 follow-up, Wayne, 3 Dec);
 *   the ring clears "for" by about 1.9px.
 */
export function InlineLinkButton({ onClick, tightRing = false, before = 'stop', children }: { onClick: () => void; tightRing?: boolean; before?: 'stop' | 'word'; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.preventDefault()
        onClick()
      }}
      className={`cursor-pointer underline text-text-muted-primary transition-colors duration-long ease-smooth hover:text-text-primary focus-visible:text-text-primary${tightRing ? ` ml-2 ${before === 'word' ? 'mr-2' : '-mr-2 pr-2'} focus-visible:outline-offset-1` : ''}`}
    >
      {children}
    </button>
  )
}
