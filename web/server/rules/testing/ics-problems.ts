// Brief W92p: the .ics spec check W94a wrote in lib/calendar/ics.test.ts, moved here unchanged (exported) so the email
// tests check the very files the emails attach (the reminder's, the event moved file, the cancel files), and
// ics.test.ts checks the files made by hand. Tests only.

/**
 * What RFC 5545 asks of a file, and RFC 5546 of a PUBLISH, as a list of what is wrong with it (none for a good file):
 * CRLF lines of at most 75 octets, folded with one space and never inside a character; content lines of a name, any
 * parameters and a value; one VCALENDAR (VERSION 2.0, a PRODID, METHOD PUBLISH) holding one VEVENT with one UID, one
 * UTC DTSTAMP, one DTSTART, at most one DTEND (after the start, with no DURATION), a SEQUENCE that is a count and is
 * there whenever it isn't 0 (`sequence`: the one the file was made with), one SUMMARY and at most one LOCATION, their
 * text escaped. RFC 5546's table also lists an ORGANIZER for PUBLISH: the club's files have none (as Add to calendar's
 * never had), so a calendar keeps the entry as the customer's own rather than an invitation from the club. This checks
 * the spec only; no real calendar opens a file here (W94a: left for the live test).
 */
export function problemsOf(file: string, sequence = 0, method: 'PUBLISH' | 'CANCEL' = 'PUBLISH'): string[] {
  const problems: string[] = []
  if (!file.endsWith('\r\n')) problems.push('does not end with CRLF')
  if (/\r(?!\n)|(?<!\r)\n/.test(file)) problems.push('a line break that is not CRLF')
  const physical = file.replace(/\r\n$/, '').split(/\r\n/)
  for (const line of physical) {
    if (new TextEncoder().encode(line).length > 75) problems.push(`over 75 octets: ${line}`)
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(line)) problems.push(`a character cut by a fold: ${line}`)
    if (/[\u0000-\u0008\u000A-\u001F\u007F]/.test(line)) problems.push(`a control character: ${JSON.stringify(line)}`)
  }
  if (/^[ \t]/.test(physical[0] ?? '')) problems.push('begins with a folded line')
  // Unfolded (3.1): a CRLF and one space or tab join two lines.
  const lines = file.replace(/\r\n$/, '').replace(/\r\n[ \t]/g, '').split('\r\n')
  const CONTENT_LINE = /^([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+=(?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*)*):(.*)$/
  const held: Record<'VCALENDAR' | 'VEVENT', Array<{ name: string; value: string }>> = { VCALENDAR: [], VEVENT: [] }
  const open: string[] = []
  let events = 0
  let calendars = 0
  for (const line of lines) {
    const match = CONTENT_LINE.exec(line)
    if (!match) {
      problems.push(`not a content line: ${line}`)
      continue
    }
    const name = (match[1] ?? '').toUpperCase()
    const value = match[3] ?? ''
    if (name === 'BEGIN') {
      const expected = ['VCALENDAR', 'VEVENT'][open.length]
      if (value !== expected) problems.push(`BEGIN:${value} where ${expected ?? 'nothing'} can begin`)
      if (value === 'VEVENT') events += 1
      if (value === 'VCALENDAR') calendars += 1
      open.push(value)
    } else if (name === 'END') {
      if (open.pop() !== value) problems.push(`END:${value} closes nothing begun`)
    } else {
      const inside = open.at(-1)
      if (inside === 'VCALENDAR' || inside === 'VEVENT') held[inside].push({ name, value })
      else problems.push(`outside the calendar: ${line}`)
    }
  }
  if (open.length > 0) problems.push(`never closed: ${open.join(', ')}`)
  if (calendars !== 1 || lines[0] !== 'BEGIN:VCALENDAR' || lines.at(-1) !== 'END:VCALENDAR') problems.push('not one VCALENDAR')
  if (events !== 1) problems.push(`${events} VEVENTs`)
  const one = (component: 'VCALENDAR' | 'VEVENT', name: string, needed: boolean): string | null => {
    const found = held[component].filter((property) => property.name === name)
    if (needed ? found.length !== 1 : found.length > 1) problems.push(`${component} has ${found.length} ${name}`)
    return found[0]?.value ?? null
  }
  if (one('VCALENDAR', 'VERSION', true) !== '2.0') problems.push('VERSION is not 2.0')
  if (!one('VCALENDAR', 'PRODID', true)) problems.push('no PRODID')
  const scale = one('VCALENDAR', 'CALSCALE', false)
  if (scale !== null && scale !== 'GREGORIAN') problems.push(`CALSCALE ${scale}`)
  if (one('VCALENDAR', 'METHOD', true) !== method) problems.push(`METHOD is not ${method}`)
  // W92p: a cancel (RFC 5546 3.2.5) says so on the event too, and a calendar takes it only with a higher SEQUENCE than the
  // entry it holds; a published file has no STATUS.
  const status = one('VEVENT', 'STATUS', false)
  if (method === 'CANCEL' && status !== 'CANCELLED') problems.push(`STATUS ${status ?? 'none'} on a cancel`)
  if (method === 'PUBLISH' && status !== null) problems.push(`STATUS ${status} on a published file`)
  const UTC = /^\d{8}T\d{6}Z$/
  if (!one('VEVENT', 'UID', true)) problems.push('no UID')
  const stamp = one('VEVENT', 'DTSTAMP', true)
  if (stamp !== null && !UTC.test(stamp)) problems.push(`DTSTAMP ${stamp} is not a UTC time`)
  const start = one('VEVENT', 'DTSTART', true)
  if (start !== null && !UTC.test(start)) problems.push(`DTSTART ${start} is not a UTC time`)
  const end = one('VEVENT', 'DTEND', false)
  if (end !== null && (!UTC.test(end) || end <= (start ?? ''))) problems.push(`DTEND ${end} is not a UTC time after DTSTART`)
  if (end !== null && held.VEVENT.some((property) => property.name === 'DURATION')) problems.push('DTEND and DURATION')
  const written = one('VEVENT', 'SEQUENCE', false)
  if (written !== null && !/^(0|[1-9]\d*)$/.test(written)) problems.push(`SEQUENCE ${written} is not a count`)
  // RFC 5546 3.2.1: there whenever it is more than 0 (with none, a calendar reads 0: RFC 5545 3.8.7.4).
  if (Number(written ?? '0') !== sequence) problems.push(`SEQUENCE ${written ?? 'none'} where the file is revision ${sequence}`)
  one('VEVENT', 'SUMMARY', true)
  one('VEVENT', 'LOCATION', false)
  for (const { name, value } of held.VEVENT.filter((property) => property.name === 'SUMMARY' || property.name === 'LOCATION')) {
    if (/(?<!\\)(?:\\\\)*[;,]/.test(value)) problems.push(`${name} has a ; or , not escaped: ${value}`)
    if (/\\(?![;,nN])/.test(value.replace(/\\\\/g, ''))) problems.push(`${name} has a \\ that escapes nothing: ${value}`)
  }
  return problems
}
