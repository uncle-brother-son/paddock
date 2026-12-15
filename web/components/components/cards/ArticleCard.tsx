import { SiteLink } from '@/components/ui/SiteLink'
import { ARTICLE_CARD_SIZES, type ArticleCardView } from '@/lib/blog/listing'

type ArticleCardProps = {
  card: ArticleCardView
  /** The `sizes` of its picture: how wide the card is drawn. */
  sizes?: string
  /** One of the first cards on the page: its picture loads at once. Any other waits until it is near. */
  priority?: boolean
}

/**
 * Figma "ArticleCard" (04 Components, 1977:50922): the picture, 4 by 5 with 4px corners on Object/Product BG; 12px
 * under it the category and the date (Label 12, 16px apart), 16px under those the title (H2), and 16px under that the
 * excerpt (Copy 14), with 8px kept free at the right. State=hover: every word in Text/Muted Primary; the keyboard's
 * focus gives it the same. The whole card is one link to the post.
 */
export function ArticleCard({ card, sizes = ARTICLE_CARD_SIZES, priority = false }: ArticleCardProps) {
  const { picture } = card
  return (
    <article data-blog="card">
      <SiteLink href={card.href} className="flex flex-col gap-12 text-text-primary transition-colors duration-short ease-smooth hover:text-text-muted-primary focus-visible:text-text-muted-primary">
        <div className="relative aspect-4/5 w-full overflow-clip rounded-s bg-object-product-bg">
          {picture ? (
            // In a <picture> so React writes no preload link for it (W83), as a ProductCard's.
            <picture>
              {/* A plain <img>: Next's image optimiser does not run on Workers. The address is Sanity's CDN, sized in lib/sanity/image.ts. */}
              <img
                src={picture.src}
                srcSet={picture.srcSet}
                sizes={sizes}
                width={picture.width}
                height={picture.height}
                alt={picture.alt}
                loading={priority ? 'eager' : 'lazy'}
                fetchPriority={priority ? 'high' : 'auto'}
                decoding="async"
                className="absolute inset-0 size-full object-cover"
              />
            </picture>
          ) : null}
        </div>
        <div className="flex flex-col gap-16 pr-8">
          {card.category || card.date ? (
            <p data-article-card="tags" className="flex flex-wrap gap-16">
              {card.category ? <span className="text-label-12">{card.category}</span> : null}
              {card.date ? (
                <time dateTime={card.date.day} className="text-label-12">
                  {card.date.line}
                </time>
              ) : null}
            </p>
          ) : null}
          <h2 className="text-h2 [overflow-wrap:anywhere]">{card.title}</h2>
          {card.excerpt ? <p className="text-copy-14">{card.excerpt}</p> : null}
        </div>
      </SiteLink>
    </article>
  )
}
