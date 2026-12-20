import { useId } from 'react'

import { BIG_PRIMARY_BUTTON, ButtonLabel } from '@/components/ui/buttons/Button'
import { SiteLink } from '@/components/ui/SiteLink'
import { MORE_INFO, type FeatureCardView } from '@/lib/memberships/feature'
import { linkAbout } from '@/lib/routes/link-name'

import { FeatureItem } from './MembershipPlanCard'

type MembershipFeatureCardProps = {
  card: FeatureCardView
  /** Where "More info" goes: the Memberships page. Null: no page holds the Memberships, and no button is drawn. */
  href: string | null
  className?: string
}

/**
 * The card of the MembershipFeature module (W116, WQ391; Figma's MembershipPlanCard as 2324:15166 draws it, 2324:15089):
 * Surface/Primary with 4px corners and 16px round what it holds.
 * - CardHeader: the tier's line in Label 12; 80px under it the name in H1 and, 12px under that, "From £45" in Copy 12,
 *   muted.
 * - 120px under that, CardBody: the ticked lines (FeatureItem, 12px between two) and, 40px under them, "More info":
 *   Figma's Button, Type=primary, Big=Yes, as a link, the card's whole width.
 * W132: the link's name says which card it is on, unseen ("More info about the Foal membership"), so three in a row are
 * told apart, in a screen reader's list of links too.
 */
export function MembershipFeatureCard({ card, href, className }: MembershipFeatureCardProps) {
  const nameId = `${useId()}-name`
  return (
    <article data-feature-card={card.id} aria-labelledby={nameId} className={`flex flex-col gap-120 overflow-clip rounded-s bg-surface-primary p-16 ${className ?? ''}`}>
      <header className="flex flex-col gap-80">
        {card.line ? (
          <p data-feature-card-part="line" className="text-label-12 text-text-primary">
            {card.line}
          </p>
        ) : null}
        <div className="flex flex-col gap-12">
          <h3 id={nameId} data-feature-card-part="name" className="text-h1 text-text-primary">
            {card.name}
          </h3>
          <p data-feature-card-part="from" className="text-copy-12 text-text-muted-primary">
            {card.from}
          </p>
        </div>
      </header>
      <div className="flex flex-col gap-40">
        <ul data-feature-card-part="lines" className="flex flex-col gap-12">
          {card.lines.map((line) => (
            <FeatureItem key={line.key}>{line.text}</FeatureItem>
          ))}
        </ul>
        {href ? (
          <SiteLink href={href} about={linkAbout(MORE_INFO, `the ${card.name} membership`, href)} className={BIG_PRIMARY_BUTTON}>
            <ButtonLabel>{MORE_INFO}</ButtonLabel>
          </SiteLink>
        ) : null}
      </div>
    </article>
  )
}
