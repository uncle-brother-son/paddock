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
      className={`relative shrink-0 text-left text-link-12 whitespace-nowrap text-text-muted-primary transition-colors duration-short ease-smooth after:absolute after:-inset-8 hover:text-text-primary ${className ?? ''}`}
    >
      {children}
    </button>
  )
}

/**
 * A press inside running words that opens a popup (the Confirm ticks' "Terms & Conditions"): underlined, in the
 * words' own size, Text/Muted Primary turning Text/Primary, as TextLink is drawn. A button, not a link: it opens the
 * page's words over the checkout, and pressing it never ticks the box its words are in.
 */
export function InlineLinkButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.preventDefault()
        onClick()
      }}
      className="cursor-pointer underline text-text-muted-primary transition-colors duration-short ease-smooth hover:text-text-primary focus-visible:text-text-primary"
    >
      {children}
    </button>
  )
}
