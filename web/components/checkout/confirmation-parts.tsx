'use client'

import type { ReactNode } from 'react'

import { Icon } from '@/components/brand/Icon'
import { BigButton } from '@/components/ui/buttons/Button'
import { TextLink } from '@/components/ui/TextLink'
import { CLUB_ADDRESS, CLUB_MAP } from '@/lib/confirmation/calendar'
import { CONFIRMATION_COPY as COPY } from '@/lib/confirmation/words'
import { signIn } from '@/lib/frame/sign-in'

// W90c: the pieces the confirmation page and a guest's signed waiver page both draw (Figma 02 Designs - Stage 1:
// Confirmation 988:6076, Guest waiver "Signed" 989:5803): a section's title, "Before you arrive", "Find us at" and the
// "Save your details" card. Each is a plain frame in Figma, not a component of its own.

/** A section's title: Label 12, Text/Primary ("Your bookings", "Before you arrive:"). The page's h1 is above it. */
export function SectionTitle({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 {...(id ? { id } : {})} className="text-label-12 text-text-primary">
      {children}
    </h2>
  )
}

/** "Before you arrive:" over its points, a bulleted list in Copy 14 (as the site's rich text draws a list), 16px under the title. */
export function BeforeYouArrive({ points }: { points: readonly string[] }) {
  return (
    <section aria-labelledby="before-you-arrive" className="flex flex-col gap-16">
      <SectionTitle id="before-you-arrive">{COPY.beforeYouArrive}</SectionTitle>
      <ul className="flex flex-col gap-12">
        {points.map((point) => (
          <li key={point} className="flex items-start gap-8 text-text-primary">
            <Icon name="bullet" />
            <p className="text-copy-14">{point}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * The club's address as a Link 12 with the arrow pointing out, 4px after it (as the checkout's Collect draws it). It
 * opens the club on a map in a new tab, told nothing of where it was opened from: no Referer (the link's own `rel`,
 * and these pages' referrer policy) and nothing of the order in its address.
 */
export function ClubAddressLink() {
  return (
    <p className="flex items-center gap-4 text-copy-12 text-text-muted-primary">
      <TextLink href={CLUB_MAP} size={12} newTab>
        {CLUB_ADDRESS}
      </TextLink>
      <Icon name="arrow" className="-rotate-45" />
    </p>
  )
}

/** "Find us at:" over the club's address, 16px under the title. */
export function FindUs() {
  return (
    <section aria-labelledby="find-us" className="flex flex-col gap-16">
      <SectionTitle id="find-us">{COPY.findUs}</SectionTitle>
      <ClubAddressLink />
    </section>
  )
}

/**
 * "Save your details" (a guest only): on Surface/Card with 4px corners and 16px all round, its title, its words and
 * Create an account (Button Type=primary, Big=Yes, the card's whole width), 16px apart. The button opens the sign-in
 * popup with the guest's email filled in and its code sent (WQ132: lib/frame/sign-in.ts).
 */
export function SaveYourDetails({ email, body }: { email: string; body: string }) {
  return (
    <section aria-labelledby="save-your-details" data-save-your-details="" className="flex flex-col gap-16 rounded-s bg-surface-card p-16">
      <SectionTitle id="save-your-details">{COPY.saveYourDetails}</SectionTitle>
      <p className="text-copy-14 text-text-primary">{body}</p>
      <BigButton onClick={() => signIn({ email })}>{COPY.createAccount}</BigButton>
    </section>
  )
}
