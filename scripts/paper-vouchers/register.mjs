// Brief W127: reads the club's register of paper gift vouchers (an .xlsx with one tab for each value). Its codes are money:
// nothing here prints one, and every error names a voucher by its tab and row.
import { execFileSync } from 'node:child_process'

const COLUMNS = { code: 'A', set: 'B', value: 'C', made: 'D', sold: 'E', expires: 'F', transfer: 'G' }
const HEADINGS = { A: 'Voucher Code', C: 'Value (£)', D: 'Date Created', E: 'Issue Date', F: 'Expiry Date' }
const HEADING_ROW = 4
export const CODE = /^TPWC-[A-Z0-9]{5}$/

const plain = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const attribute = (tag, name) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1] ?? null

/** Excel's day number as a date. */
const dayOf = (number) => new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(number)) * 86_400_000).toISOString().slice(0, 10)

/** So many months on, the month's last day when there is no such day: Excel's EDATE, and Postgres's own sum. */
export function monthsOn(day, months) {
  const [year, month, date] = day.split('-').map(Number)
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate()
  return new Date(Date.UTC(year, month - 1 + months, Math.min(date, last))).toISOString().slice(0, 10)
}

/** For each cell style, whether it is green (a theme colour: a person marked it), not coloured, or another colour. */
function coloursOf(styles) {
  const fills = [...(/<fills[^>]*>(.*?)<\/fills>/s.exec(styles)?.[1] ?? '').matchAll(/<fill>(.*?)<\/fill>/gs)].map(([, fill]) => {
    if (!/patternType="solid"/.test(fill)) return 'plain'
    return /<fgColor[^>]*\stheme="/.test(fill) ? 'green' : 'other'
  })
  return [...(/<cellXfs[^>]*>(.*?)<\/cellXfs>/s.exec(styles)?.[1] ?? '').matchAll(/<xf\s([^>]*)/g)].map(([, xf]) => fills[Number(attribute(xf, 'fillId'))] ?? 'other')
}

/**
 * Every voucher in the register, in its order: `place` ("£20 row 5"), code, value, the day it was made, the day it was sold
 * (null: not sold), its expiry as the sheet has it, and whether its code is green (written on a physical card).
 * `part` answers one of the workbook's files as text. Anything it can't read is refused, by tab and row.
 */
export function vouchersOf(part) {
  const strings = [...part('xl/sharedStrings.xml').matchAll(/<si>(.*?)<\/si>/gs)].map(([, one]) => plain([...one.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map(([, text]) => text).join('')))
  const colours = coloursOf(part('xl/styles.xml'))
  const files = new Map([...part('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s([^>]*)/g)].map(([, tag]) => [attribute(tag, 'Id'), attribute(tag, 'Target')]))
  const vouchers = []
  const problems = []
  for (const [, tag] of part('xl/workbook.xml').matchAll(/<sheet\s([^>]*)/g)) {
    const name = plain(attribute(tag, 'name') ?? '')
    const tab = /^(£(\d+)) Gift Vouchers$/.exec(name)
    if (!tab) throw new Error(`The register has a tab I don’t know: ${name}.`)
    const sheet = part(`xl/${(files.get(attribute(tag, 'r:id')) ?? '').replace(/^\/?(xl\/)?/, '')}`)
    for (const [, rowTag, body] of sheet.matchAll(/<row\s([^>]*?)(?:\/>|>(.*?)<\/row>)/gs)) {
      const row = Number(attribute(rowTag, 'r'))
      const cells = {}
      const styles = {}
      for (const [, cellTag, inside] of (body ?? '').matchAll(/<c\s([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)) {
        const column = (attribute(cellTag, 'r') ?? '').replace(/\d/g, '')
        const value = /<v>([^<]*)<\/v>/.exec(inside ?? '')?.[1] ?? ''
        if (attribute(cellTag, 't') === 'inlineStr') problems.push(`${tab[1]} row ${row}: a cell I can’t read`)
        cells[column] = value === '' ? '' : (attribute(cellTag, 't') === 's' ? (strings[Number(value)] ?? '') : plain(value)).trim()
        styles[column] = colours[Number(attribute(cellTag, 's') ?? 0)] ?? 'other'
      }
      if (row === HEADING_ROW) {
        const wrong = Object.entries(HEADINGS).filter(([column, heading]) => cells[column] !== heading)
        if (wrong.length > 0) throw new Error(`The ${tab[1]} tab has other columns than expected: ${wrong.map(([column]) => column).join(', ')}.`)
      }
      if (row <= HEADING_ROW) continue
      const at = (key) => cells[COLUMNS[key]] ?? ''
      if (['code', 'value', 'made', 'sold'].every((key) => at(key) === '')) continue
      const wrong = (what) => problems.push(`${tab[1]} row ${row}: ${what}`)
      if (!CODE.test(at('code'))) wrong('not a code in the usual form')
      if (at('value') !== tab[2]) wrong('its value isn’t its tab’s')
      for (const key of ['made', 'sold', 'expires']) if (at(key) !== '' && !/^\d+(\.0+)?$/.test(at(key))) wrong(`its ${key === 'made' ? 'created' : key === 'sold' ? 'issue' : 'expiry'} date isn’t a date`)
      if (at('made') === '') wrong('no created date')
      const colour = styles[COLUMNS.code] ?? 'other'
      if (colour === 'other') wrong('its code has a colour I don’t know')
      vouchers.push({
        place: `${tab[1]} row ${row}`,
        tab: tab[1],
        code: at('code'),
        value: Number(at('value')),
        made: dayOf(at('made')),
        sold: at('sold') === '' ? null : dayOf(at('sold')),
        expires: at('expires') === '' ? null : dayOf(at('expires')),
        green: colour === 'green',
        transfer: at('transfer'),
      })
    }
  }
  if (problems.length > 0) throw new Error(`The register can’t be read:\n${problems.map((one) => `- ${one}`).join('\n')}`)
  if (vouchers.length === 0) throw new Error('The register has no vouchers in it.')
  return vouchers
}

/** The register at `file`, read with the Mac's own unzip: an .xlsx is a zip of text files. */
export const readRegister = (file) => vouchersOf((name) => execFileSync('/usr/bin/unzip', ['-p', file, name], { encoding: 'utf8', maxBuffer: 20_000_000, stdio: ['ignore', 'pipe', 'ignore'] }))
