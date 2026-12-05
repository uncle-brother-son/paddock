import type { ReactNode } from 'react'

/**
 * Figma "AttentionCard" (04 Components, 1236:4120): "Dashboard "Needs your attention" item: title, message and one action
 * button. Desktop: button on the right. Mobile: button below." On Surface/Card with 4px corners and 16px all round: its
 * title (Label 12 Text/Primary), 8px on its message (Copy 12 Text/Muted Primary), and its button (Button Type=secondary,
 * Big=No) 16px from them. Device=desktop (1236:4118) puts the button at the right, the words filling the rest and both
 * centred on the line; Device=mobile (1236:4119) puts it under them. Which is the card's own width: desktop from 560 (the
 * Dashboard's 881 column), mobile under it (a phone's 358), as Store credit's history items.
 *
 * W92d: the account's Dashboard. A card whose press isn't built yet has no button (WQ198; lib/account/presses.ts): its
 * words alone, as drawn.
 */
export function AttentionCard({ kind, title, message, action = null }: { kind: string; title: string; message: string; /** Its button; null with none. */ action?: ReactNode }) {
  return (
    <article data-attention-card={kind} className="@container rounded-s bg-surface-card p-16">
      <div className="flex flex-col items-start gap-16 @min-[560px]:flex-row @min-[560px]:items-center">
        <div data-attention-words="" className="flex w-full min-w-0 flex-col gap-8 @min-[560px]:w-auto @min-[560px]:flex-1">
          <h3 className="text-label-12 text-text-primary">{title}</h3>
          <p className="text-copy-12 text-text-muted-primary">{message}</p>
        </div>
        {action ? <div className="max-w-full shrink-0">{action}</div> : null}
      </div>
    </article>
  )
}
