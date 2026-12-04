import type { ReactNode } from 'react'

/**
 * Figma "EmptyState" (04 Components, 1183:5955): "Empty list or no-membership message for account sections. Title,
 * Body, optional Button (secondary)." On Surface/Card, 16px all round and 16px apart: the title in Label 12
 * Text/Primary, the words in Copy 14 Text/Muted Primary, and its button. As wide as what holds it. Figma draws it with
 * square corners (every card and button beside it has 4px ones): built as drawn, and listed for Wayne (W92a report).
 * W92a: the account's Bookings and Events with nothing upcoming.
 */
export function EmptyState({ title, body, action = null }: { title: string; body: string; /** Its button; null with none. */ action?: ReactNode }) {
  return (
    <div data-empty-state="" className="flex w-full flex-col items-start gap-16 bg-surface-card p-16">
      <h2 className="text-label-12 text-text-primary">{title}</h2>
      <p className="text-copy-14 text-text-muted-primary">{body}</p>
      {action}
    </div>
  )
}
