import type { SummaryItemView } from '@/lib/checkout/summary'

/** The picture is 48px wide, as drawn, whatever the window. */
const SUMMARY_PICTURE_SIZES = '48px'

/**
 * Figma "SummaryItem" (04 Components, 956:15641): one line of the order summary. The picture, 48 by 60 with 4px
 * corners on Object/Product BG (empty when the line has none); the name in Label 12 and each further line in Copy 12,
 * muted, 8px apart; the Worker's figure at the right in Label 12, never wrapped. No controls: the bag changes the
 * lines (W90a). W144b: before the first quote the figure's place is empty at about its width, so no words beside it wrap
 * anew when it comes. The picture is the line's own, from the page that added it; it says nothing a screen reader needs.
 */
export function SummaryItem({ item }: { item: SummaryItemView }) {
  return (
    <li data-summary-item={item.lineId} className="flex items-start gap-12">
      <span className="relative block h-[60px] w-[48px] shrink-0 overflow-clip rounded-s bg-object-product-bg">
        {item.picture ? (
          // eslint-disable-next-line @next/next/no-img-element -- Sanity's CDN picture with its own widths, as the bag draws it.
          <img src={item.picture.src} srcSet={item.picture.srcSet} sizes={SUMMARY_PICTURE_SIZES} alt="" loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover" />
        ) : null}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-8">
        <p className="text-label-12 text-text-primary">{item.title}</p>
        {item.lines.map((line, index) => (
          <p key={index} className="text-copy-12 text-text-muted-primary">
            {line}
          </p>
        ))}
      </div>
      <p className="shrink-0 text-label-12 whitespace-nowrap text-text-primary">{item.price || (item.priceRoom ? <span className="invisible">{item.priceRoom}</span> : null)}</p>
    </li>
  )
}
