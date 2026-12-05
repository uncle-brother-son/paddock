import type { ReactNode } from 'react'

/**
 * Figma "Stat" (04 Components, 1138:11298): "Dashboard summary tile: label, figure, short detail and a link to the
 * section." On Surface/Card with 4px corners and 16px all round, its parts 16px apart: the Feature (its title in Label 12
 * Text/Muted Primary, 8px on its figure in H1 Text/Primary), its note (Copy 12 Text/Muted Primary) and its button
 * (Button Type=secondary, Big=No). W92d: the account's Dashboard ("Store credit | £30 | Use at checkout | History").
 *
 * Not drawn: a note of more than one line (a Herd member's add-on credits under "Renews on …"), its lines 4px apart, as a
 * failed payment's on the MembershipCard; and stats of unequal notes side by side: each is as tall as the row, its button
 * at the foot.
 */
export function Stat({ title, value, notes, action = null }: { title: string; value: string; notes: string[]; /** Its button; null with none. */ action?: ReactNode }) {
  return (
    <article data-stat="" className="flex h-full flex-col items-start gap-16 rounded-s bg-surface-card p-16">
      <div data-stat-feature="" className="flex flex-col items-start gap-8">
        <h2 className="text-label-12 text-text-muted-primary">{title}</h2>
        <p className="text-h1 text-text-primary">{value}</p>
      </div>
      {notes.length > 0 ? (
        <div data-stat-notes="" className="flex flex-col gap-4">
          {notes.map((note) => (
            <p key={note} className="text-copy-12 text-text-muted-primary">
              {note}
            </p>
          ))}
        </div>
      ) : null}
      {action ? <div className="mt-auto max-w-full">{action}</div> : null}
    </article>
  )
}
