/**
 * Figma "DetailRow" (04 Components, 1138:10948): a line of a detail page, "Your place (Waiver accepted) 1 session
 * credit": its name in Copy 12 Text/Primary, 8px on its note in brackets (Copy 12, Text/Muted Primary; Show status
 * off: none), and its figure at the right in Copy 12 Text/Muted Primary. W92a: the account's booking and event booking
 * pages (BookingDetailCard); W92b's order page takes it too.
 *
 * Figma lets a figure wrap when the line is tight (Event booking, Upcoming, on a phone: "£20" over ".00"); here a figure
 * never wraps: the note moves under the name instead, 8px down, and wraps itself when it is longer than the line.
 *
 * W92m: `wraps`, a row whose value is words and not a figure (the move's "From": "08:00 - Thursday 12 November - Off-Peak"):
 * they wrap where the line is too short for them, and the name, a word or two, doesn't.
 */
export function DetailRow({ label, status, value, wraps = false }: { label: string; status: string | null; value: string | null; wraps?: boolean }) {
  return (
    <li data-detail-row="" className="flex items-start gap-8">
      <span className={`flex gap-8 ${wraps ? 'shrink-0' : 'min-w-0 flex-1 flex-wrap'}`}>
        <span className="min-w-0 text-copy-12 text-text-primary">{label}</span>
        {status ? (
          <>
            {/* A space between the two, for a screen reader: side by side with only a gap, they are read as one word. */}{' '}
            <span className="min-w-0 text-copy-12 text-text-muted-primary">{status}</span>
          </>
        ) : null}
      </span>
      {value ? <span className={`text-right text-copy-12 text-text-muted-primary ${wraps ? 'min-w-0 flex-1' : 'shrink-0 whitespace-nowrap'}`}>{value}</span> : null}
    </li>
  )
}
