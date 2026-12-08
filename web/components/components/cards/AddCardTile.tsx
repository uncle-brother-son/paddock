import type { ReactNode } from 'react'

/**
 * W92h: Figma "AddCardTile" (04 Components, 1180:23380; on Personal info with no saved card, 1180:23182): where the
 * saved card would be, on Surface/Card, twice as wide as it is tall (as SavedCard), 16px all round, its press ("Add
 * card", Link 12 Text/Muted Primary) in its middle. WQ225 (Wayne, 8 Dec): its corners are 4px, as the saved card's
 * (the No saved cards frames draw 4; only the tile set into Personal info, 1080:11729, was square). G14: one card a
 * customer, so it shows only when no card is saved.
 */
export function AddCardTile({ children }: { /** Its press (Add card). */ children: ReactNode }) {
  return (
    <div data-add-card-tile="" className="flex aspect-[2/1] flex-col items-center justify-center rounded-s bg-surface-card p-16">
      {children}
    </div>
  )
}
