// Brief W92o (Q-A8 / WQ244): the readable half of "Download my data": one HTML file, attached to its email, that opens in
// any browser with no connection (no link, picture, font or script in it). Nothing is worked out here: it is given its
// words and values (server/rules/customer/data-export.ts), and React writes each one as text, so nothing a customer ever
// typed can become part of the page. Figma draws no such file: the emails' own colours and system fonts, sized to be read
// on a phone and to print.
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

/**
 * Written once, where an email must repeat its styles on every line (W92o3, S6): repeated here, they were three quarters of the
 * file, and making it for a long visit history took all the memory a Worker has (customer/data-export-memory.test.ts).
 */
const STYLES = `
body { margin: 0; padding: 32px 16px; background-color: ${EMAIL_COLOURS.surface}; color: ${EMAIL_COLOURS.text}; font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 16px; line-height: 24px; }
main { max-width: 720px; margin: 0 auto; }
h1, h2 { font-family: 'Times New Roman', serif; font-weight: 400; }
h1 { margin: 0 0 16px; font-size: 32px; line-height: 40px; }
h2 { margin: 40px 0 16px; font-size: 24px; line-height: 32px; }
h3 { margin: 0 0 8px; font-size: 16px; line-height: 24px; font-weight: 600; }
p { margin: 0 0 8px; }
section > div { margin: 0 0 8px; padding: 16px; border-radius: 4px; background-color: ${EMAIL_COLOURS.card}; }
dl { margin: 0; }
dl > div { display: flex; flex-wrap: wrap; column-gap: 16px; margin: 0 0 4px; }
dt { flex: 0 0 176px; color: ${EMAIL_COLOURS.muted}; }
dd { flex: 1 1 240px; margin: 0; overflow-wrap: anywhere; white-space: pre-line; }
`

export function DataFile({ title, intro, sections, notes }: DataFileProps) {
  return (
    <html lang="en-GB">
      {/* eslint-disable-next-line @next/next/no-head-element -- a file of its own, not a page of the site */}
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <style>{STYLES}</style>
      </head>
      <body>
        <main>
          <h1>{title}</h1>
          {intro.map((line, index) => (
            <p key={index}>{line}</p>
          ))}
          {sections.map((section) => (
            <section key={section.title}>
              <h2>{section.title}</h2>
              {section.entries.length === 0 ? <p>{section.none}</p> : null}
              {section.entries.map((entry, index) => (
                <div key={index}>
                  {entry.title ? <h3>{entry.title}</h3> : null}
                  <dl>
                    {entry.rows.map((row, at) => (
                      <div key={at}>
                        <dt>{row.label}</dt>
                        <dd>{row.value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </section>
          ))}
          <section>
            <h2>{notes.title}</h2>
            {notes.lines.map((line, index) => (
              <p key={index}>{line}</p>
            ))}
          </section>
        </main>
      </body>
    </html>
  )
}
