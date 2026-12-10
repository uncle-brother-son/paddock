// Brief W92o (Q-A9 / WQ244): the readable half of "Download my data": one HTML file, attached to its email, that opens in
// any browser with no connection (no link, picture, font or script in it). Nothing is worked out here: it is given its
// words and values (server/rules/customer/data-export.ts), and React writes each one as text, so nothing a customer ever
// typed can become part of the page. Figma draws no such file: the emails' own colours and system fonts, sized to be read
// on a phone and to print.
import type { CSSProperties } from 'react'
import { EMAIL_COLOURS } from './sign-in-code'

export interface DataFileEntry {
  /** What the entry is ("Contrast Therapy"); none for a section that is one list of facts. */
  title?: string
  rows: Array<{ label: string; value: string }>
}

export interface DataFileProps {
  title: string
  intro: string[]
  /** Each part of the file; `none` is said in place of an empty one. */
  sections: Array<{ title: string; none: string; entries: DataFileEntry[] }>
  /** What the file leaves out, last. */
  notes: { title: string; lines: string[] }
}

const PAGE: CSSProperties = { backgroundColor: EMAIL_COLOURS.surface, color: EMAIL_COLOURS.text, fontFamily: "'Helvetica Neue', Helvetica, Arial, sans-serif", fontSize: '16px', lineHeight: '24px', margin: 0, padding: '32px 16px' }
const COLUMN: CSSProperties = { maxWidth: '720px', margin: '0 auto' }
const H1: CSSProperties = { fontFamily: "'Times New Roman', serif", fontWeight: 400, fontSize: '32px', lineHeight: '40px', margin: '0 0 16px' }
const H2: CSSProperties = { fontFamily: "'Times New Roman', serif", fontWeight: 400, fontSize: '24px', lineHeight: '32px', margin: '40px 0 16px' }
const H3: CSSProperties = { fontSize: '16px', lineHeight: '24px', fontWeight: 600, margin: '0 0 8px' }
const ENTRY: CSSProperties = { backgroundColor: EMAIL_COLOURS.card, borderRadius: '4px', padding: '16px', margin: '0 0 8px' }
const ROW: CSSProperties = { display: 'flex', flexWrap: 'wrap', columnGap: '16px', margin: '0 0 4px' }
const LABEL: CSSProperties = { flex: '0 0 176px', color: EMAIL_COLOURS.muted }
const VALUE: CSSProperties = { flex: '1 1 240px', margin: 0, overflowWrap: 'anywhere' }
const PARAGRAPH: CSSProperties = { margin: '0 0 8px' }

export function DataFile({ title, intro, sections, notes }: DataFileProps) {
  return (
    <html lang="en-GB">
      {/* eslint-disable-next-line @next/next/no-head-element -- a file of its own, not a page of the site */}
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
      </head>
      <body style={PAGE}>
        <main style={COLUMN}>
          <h1 style={H1}>{title}</h1>
          {intro.map((line, index) => (
            <p key={index} style={PARAGRAPH}>
              {line}
            </p>
          ))}
          {sections.map((section) => (
            <section key={section.title}>
              <h2 style={H2}>{section.title}</h2>
              {section.entries.length === 0 ? <p style={PARAGRAPH}>{section.none}</p> : null}
              {section.entries.map((entry, index) => (
                <div key={index} style={ENTRY}>
                  {entry.title ? <h3 style={H3}>{entry.title}</h3> : null}
                  <dl style={{ margin: 0 }}>
                    {entry.rows.map((row, at) => (
                      <div key={at} style={ROW}>
                        <dt style={LABEL}>{row.label}</dt>
                        <dd style={VALUE}>{row.value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </section>
          ))}
          <section>
            <h2 style={H2}>{notes.title}</h2>
            {notes.lines.map((line, index) => (
              <p key={index} style={PARAGRAPH}>
                {line}
              </p>
            ))}
          </section>
        </main>
      </body>
    </html>
  )
}
