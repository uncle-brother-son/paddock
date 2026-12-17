// Brief W110: the import's report, as text. Counts and Wix ids only: never a name, an address, a phone number or a gift
// card's code, so the file can be kept beside the brief's other logs.

/** Each note's heading, in the order the report has them: what a person needs to act on first. */
const HEADINGS = {
  membership: [
    ['paused', 'Paused on Wix: NOT imported, for staff to set up by hand'],
    ['second_membership', 'A second monthly plan for the same person: NOT imported (the paid one was kept, or the earliest of two alike)'],
    ['has_a_membership_here', 'The person has a membership here already: NOT imported'],
    ['ended_already', 'Cancelled, and its last day has passed: NOT imported'],
    ['plan_not_known', 'A plan we have no match for: NOT imported'],
    ['status_not_known', 'A status we don’t know: NOT imported'],
    ['no_email', 'No email: NOT imported'],
    ['date_missing', 'A date is missing: NOT imported'],
    ['sessions_left_missing', 'The sessions left are missing: NOT imported'],
    ['cancelling', 'Cancelling: imported with its last day, no card needed, never charged'],
    ['payment_not_taken', 'Wix had not taken the payment (UNPAID or FAILED): imported as waiting for a card'],
    ['renewal_date_passed', 'The next payment date is today or has passed: imported as waiting for a card, with the payment showing as due. Its three days start when the Wix emails are turned on'],
    ['payment_day_moved', 'The next payment is on a different day of the month from the start'],
    ['more_sessions_than_the_plan', 'More sessions left than the plan gives in a month: imported as Wix has it'],
  ],
  pass: [
    ['status_not_known', 'A status we don’t know: NOT imported'],
    ['no_email', 'No email: NOT imported'],
    ['date_missing', 'A date is missing: NOT imported'],
    ['sessions_left_missing', 'The sessions left are missing: NOT imported'],
    ['two_session_package', 'A 2 Session Package: imported as the type named, with its own sessions left and expiry'],
    ['payment_not_taken', 'Wix had not taken the payment: imported'],
    ['no_sessions_left', 'No sessions left: imported for the history, never offered'],
    ['expired', 'Expired already: imported for the history, never offered'],
  ],
  session: [
    ['one_off_session_made', 'One-off sessions made, because there was none at that time: for staff to look at'],
    ['session_lengthened', 'Our own session at that time made into the 90-minute one'],
    ['session_closed', 'Our sessions a 90-minute one runs into: closed, so nothing can be sold into them'],
    ['left_open_has_a_booking', 'A 90-minute one runs into these, but somebody is booked on them here: LEFT OPEN, for staff to sort out'],
  ],
  booking: [
    ['ninety_minutes', 'A 90-minute session that isn’t one of the four agreed: NOT imported, for the club to handle by hand'],
    ['ninety_now_sixty', 'Sold as 90 minutes: imported into the 60-minute session at that time. Staff give the difference from what was paid as store credit'],
    ['ninety_in_a_sixty', 'A 90-minute booking whose time has a 60-minute session of ours with somebody on it: imported into that session, for staff to sort out'],
    ['moved_to_a_new_time', 'Moved to a time the new timetable has: imported there, and emailed once the Wix emails are turned on'],
    ['title_not_known', 'A title we have no match for: NOT imported'],
    ['unfinished_checkout', 'An unfinished Wix checkout (CREATED): NOT imported'],
    ['started_already', 'Started before the import: NOT imported'],
    ['status_not_known', 'A status we don’t know: NOT imported'],
    ['payment_not_known', 'A payment we don’t know: NOT imported'],
    ['no_email', 'No email: NOT imported'],
    ['date_missing', 'A date is missing: NOT imported'],
    ['party_size_not_known', 'A party size we can’t read: NOT imported'],
    ['no_price', 'Owed at the desk, with no price to charge: NOT imported'],
    ['over_capacity', 'Over the session’s capacity: imported'],
    ['second_booking_that_day', 'The customer has another booking that day: imported'],
    ['overlaps_another_booking', 'Overlaps a booking in another session: imported'],
    ['session_is_blocked', 'Its session is blocked here: imported'],
    ['group_size_to_confirm', 'A private session with no group size: imported as 1 person with the whole session, for staff to confirm'],
    ['party_size_blank', 'A public session with no party size: imported as 1 person'],
    ['owes_at_the_desk', 'Not paid: imported as Payment needed, for the desk to take'],
    ['nothing_to_pay', 'Nothing to pay on Wix: imported as confirmed'],
    ['paid_amount_not_known', 'Paid on Wix, but the file has no amount: imported at £0, so cancelling it gives no store credit'],
  ],
  gift_card: [
    ['code_to_come', 'Its full code is still to come: NOT imported yet'],
    ['balance_missing', 'No balance we can read: NOT imported'],
    ['date_missing', 'An expiry we can’t read: NOT imported'],
    ['code_is_ours_already', 'A gift card here has the same code: NOT imported'],
    ['no_expiry', 'No expiry on Wix: imported with the expiry shown'],
    ['expired', 'Expired: imported, and can’t be spent'],
  ],
  customer: [['not_a_contact', 'Has a plan or a booking but isn’t in the contacts file: made from the plan or the booking (a hash, not a Wix id)']],
}
const TITLES = { membership: 'Memberships', pass: 'Session passes', session: 'Sessions', booking: 'Bookings', gift_card: 'Gift cards', customer: 'Customers' }

const table = (counts) => {
  const rows = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))
  return [...rows.map(([name, n]) => `- ${name}: ${n}`), `- Total: ${rows.reduce((sum, [, n]) => sum + n, 0)}`]
}
const extras = (note) =>
  Object.entries(note)
    .filter(([key]) => !['kind', 'id', 'why'].includes(key))
    .map(([key, value]) => `${key}: ${value}`)
    .join(', ')

/** `result`: null for a dry run. */
export function reportOf({ plan, files, facts, mode, result }) {
  const { counts, notes } = plan
  const lines = [
    `# Wix import: ${mode}`,
    '',
    `Files: ${files.source === 'rehearsal' ? 'the made-up rehearsal set' : 'the Wix exports'}. Today in London: ${facts.today}. Counts and Wix ids only.`,
    ...(facts.migrationApplied ? [] : ['', 'Migration 055 is not applied to this database yet: a real run would be refused.']),
    '',
    '## Customers',
    `- Contacts in the file: ${counts.contacts}, ${counts.contactsWithNoEmail} with no email (left out)`,
    `- New: ${counts.customersNew}`,
    `- Matched to a customer here: ${counts.customersMatched}`,
    `- Imported before: ${counts.customersAlreadyImported}`,
    `- New, with no name on Wix: ${counts.customersWithNoName}`,
    `- News and offers ticked: ${counts.newsTicks}`,
    `- Text messages ticked: ${counts.textTicks}`,
    '',
    '## Memberships, by our plan',
    ...table(counts.memberships),
    '',
    '## Session passes, by Wix package',
    ...table(counts.passes),
    '',
    '## Bookings, by our service',
    ...table(counts.bookings),
    '',
    '## Gift cards',
    `- Cards: ${counts.giftCards}, worth £${counts.giftCardsValue} in all${files.giftCardsHaveCodes ? '' : ' (their codes are still to come, so none is written)'}`,
    '',
    '## Imported before, and left alone',
    ...Object.entries(counts.alreadyImported).map(([kind, n]) => `- ${TITLES[kind]}: ${n}`),
  ]
  if (plan.closing.length + plan.lengthened.length > 0) lines.push('', '## Sessions changed for the 90-minute ones', `- Closed: ${plan.closing.length}`, `- Made longer: ${plan.lengthened.length}`)
  if (!files.bookingsHaveAmounts) lines.push('', 'The bookings file has no amount column, so every booking paid on Wix is recorded at £0.')
  for (const [kind, headings] of Object.entries(HEADINGS)) {
    const known = new Set(headings.map(([why]) => why))
    const all = [...headings, ...[...new Set(notes.filter((one) => one.kind === kind && !known.has(one.why)).map((one) => one.why))].map((why) => [why, why])]
    for (const [why, heading] of all) {
      const found = notes.filter((one) => one.kind === kind && one.why === why)
      if (found.length === 0) continue
      lines.push('', `## ${TITLES[kind]}: ${heading} (${found.length})`, ...found.map((one) => `- ${one.id}${extras(one) ? ` (${extras(one)})` : ''}`))
    }
  }
  const would = { customer: plan.customers.length, membership: plan.memberships.length, pass: plan.passes.length, session: plan.sessions.length, booking: plan.bookings.length, gift_card: plan.giftCards.length }
  lines.push(
    '',
    '## What the undo removes',
    ...Object.entries(result?.made ?? would).map(([kind, n]) => `- ${TITLES[kind]}: ${n}`),
    `- Customers only matched are never touched (${plan.matched.length}).`,
    ...(plan.closing.length + plan.lengthened.length > 0 ? ['- The sessions closed or made longer for a 90-minute one are put back as they were.'] : []),
    '- Anything used here since (money taken or given, a Stripe subscription, a real person’s sign-in) is kept and listed instead.'
  )
  if (result) lines.push('', `Batch: ${result.batchId}. To take it out: node scripts/import-wix/index.mjs --undo ${result.batchId} --write`)
  else if (mode === 'real run') lines.push('', 'Nothing was new, so nothing was written.')
  return `${lines.join('\n')}\n`
}

export function undoReportOf(result, write) {
  return `${[
    `# Wix import: undo${write ? '' : ' (dry run: nothing changed)'}`,
    '',
    `Batch: ${result.batchId} (${result.source}).`,
    '',
    write ? '## Removed' : '## Would be removed',
    ...Object.entries(result.removed).map(([kind, n]) => `- ${TITLES[kind]}: ${n}${!write && (kind === 'customer' || kind === 'session') ? ' at least (the rest once what they have is gone)' : ''}`),
    ...(result.restored.reopened > 0 ? [`- Sessions ${write ? 'opened' : 'to open'} again: ${result.restored.reopened}`] : []),
    ...(result.restored.shortened > 0 ? [`- Sessions ${write ? 'put' : 'to put'} back to their own length: ${result.restored.shortened}`] : []),
    '',
    `## Kept, because they have been used here since (${result.kept.length})`,
    ...result.kept.map((row) => `- ${TITLES[row.kind]}: ${row.id}`),
  ].join('\n')}\n`
}
