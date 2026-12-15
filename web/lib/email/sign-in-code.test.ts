import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { render } from 'react-email'
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { CONFIRM_SIGNUP_EMAIL_WORDS, CONFIRM_SIGNUP_SUBJECT, ConfirmSignupEmail, EMAIL_COLOURS, EMAIL_WORDMARK, SIGN_IN_EMAIL_WORDS, SIGN_IN_LINK, SIGN_IN_SUBJECT, SignInCodeEmail, SUPABASE_FIELDS } from './sign-in-code'

// Brief W85a item 5: the sign-in email as Supabase is given it, for two of Supabase's templates: Magic Link (this
// HTML) and Confirm signup (since W92z2 the same less its button: the second describe below). With
// SIGN_IN_EMAIL_OUT=<folder> set, the two files are written there for Wayne to paste into Supabase (Authentication >
// Emails), each with its subject line at the top as a comment to copy into the Subject box.

const html = async (): Promise<string> => render(createElement(SignInCodeEmail))
const confirmSignup = async (): Promise<string> => render(createElement(ConfirmSignupEmail))
/** The HTML with `&amp;` read back as `&`, as a browser reads an attribute. */
const asRead = (text: string) => text.replaceAll('&amp;', '&')
/** One block of the content with `marker` in it: the table round it, which holds no other table. '' when it isn't there. */
const blockWith = (page: string, marker: string): string => {
  const at = page.indexOf(marker)
  if (at < 0) return ''
  return page.slice(page.lastIndexOf('<table', at), page.indexOf('</table>', at) + '</table>'.length)
}
/** What Supabase is given: a file for each of the two templates. */
const templates = async (): Promise<Array<{ file: string; template: string; subject: string; page: string }>> => [
  { file: 'magic-link.html', template: 'Magic Link', subject: SIGN_IN_SUBJECT, page: await html() },
  { file: 'confirm-signup.html', template: 'Confirm signup', subject: CONFIRM_SIGNUP_SUBJECT, page: await confirmSignup() },
]

describe('the sign-in email (W85a item 5)', () => {
  it("leaves Supabase's fields for Supabase: the code large, and the Sign in button to the link page with the token's hash and the page they were on", async () => {
    const page = asRead(await html())
    expect(page).toContain(SUPABASE_FIELDS.token)
    expect(SIGN_IN_LINK).toBe('{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&next={{ .RedirectTo }}')
    expect(page).toContain(`href="${SIGN_IN_LINK}"`)
    // The code in the H1 size (24px), in its own box.
    expect(page).toMatch(/background-color:#e9e6db[^>]*>[\s\S]*?font-size:24px[^>]*>\{\{ \.Token \}\}</)
    // No other Go template text: nothing Supabase would refuse or fill wrongly.
    expect([...page.matchAll(/\{\{[^}]*\}\}/g)].map(([field]) => field).filter((field) => !Object.values(SUPABASE_FIELDS).includes(field as never))).toEqual([])
  })

  it("Figma's words, in its order, and the line to ignore it", async () => {
    // From the heading on: the inbox preview line (hidden, before it) repeats the intro.
    const full = await html()
    const page = full.slice(full.indexOf('<h1'))
    expect(full).toMatch(/display:none[^>]*>Enter this code where you asked to sign in\./)
    const at = Object.values(SIGN_IN_EMAIL_WORDS).map((words) => page.indexOf(words))
    expect(at.every((index) => index >= 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    expect(SIGN_IN_EMAIL_WORDS.ignore).toBe('If you didn’t ask to sign in, you can ignore this email.')
  })

  it('works in mail clients: inline styles only (no <style> block, no class), solid colours, the wordmark as a PNG with its size, no script', async () => {
    const page = await html()
    expect(page).not.toMatch(/<style|<script|<link |class="|rgba\(|var\(--/)
    for (const colour of Object.values(EMAIL_COLOURS)) expect(page).toContain(colour)
    expect(page).toContain('lang="en-GB"')
  })

  // Level 3 (Wayne, 28 Nov): Figma's new Header (1932:39358) and Footer (1932:39368).
  it('the header is the full wordmark alone, as a PNG on the site three times its drawn size', async () => {
    const page = await html()
    expect(page).toContain(`src="{{ .SiteURL }}${EMAIL_WORDMARK.path}"`)
    expect(page).toMatch(/<img[^>]*width="284"[^>]*height="35"|<img[^>]*height="35"[^>]*width="284"/)
    const file = path.join(__dirname, '../../public', EMAIL_WORDMARK.path)
    expect(existsSync(file)).toBe(true)
    // A PNG's width and height are bytes 16 to 24 of its header.
    const header = readFileSync(file)
    expect([header.readUInt32BE(16), header.readUInt32BE(20)]).toEqual([EMAIL_WORDMARK.width * 3, EMAIL_WORDMARK.height * 3])
    // The older logo stays for the template Supabase holds until this one is pasted in.
    expect(existsSync(path.join(__dirname, '../../public/email/paddock-logo.png'))).toBe(true)
  })

  it('no menu links and no "Your code" label: the only links are the wordmark (home) and Sign in; the footer is the copyright line', async () => {
    const page = asRead(await html())
    expect([...page.matchAll(/<a [^>]*href="([^"]*)"/g)].map(([, href]) => href)).toEqual(['{{ .SiteURL }}', SIGN_IN_LINK])
    expect(page).not.toMatch(/Your code|Account|>Book<|Terms|Privacy/)
    const footer = page.slice(page.indexOf(SIGN_IN_EMAIL_WORDS.ignore))
    expect(footer).toMatch(/font-size:10px[^>]*>©2026 The Paddock Wellness Club</)
  })

  it("Figma's gaps between the words: 32 between blocks, less where each line puts its capitals", async () => {
    const page = await html()
    // The heading's capitals 32 below the header (its line puts them 4 down), the intro 32 below the heading's baseline.
    expect(page).toMatch(/padding:28px 16px 0[^>]*>[\s\S]*?<h1/)
    expect(page).toMatch(/padding:24\.5px 16px 0[^>]*>[\s\S]*?Enter this code/)
    // The code: 16 round it inside its card. The button: 12 above and below its words.
    expect(page).toContain('padding:12px 16px 13px')
    expect(page).toMatch(/padding:10px 32px 10\.5px/)
  })

  // Brief W90d2 item 5 (WQ176): the email's background reaches the bottom of the mail window (as the checkout's emails:
  // checkout-emails.test.ts). The colour is on <html> and <body> (a style, and `bgcolor`), and on one outer table as wide
  // and as tall as the window, which holds the email at its top; the email itself is as it was.
  it('fills the mail window: the colour on <html> and <body> as a style and as bgcolor, and one outer table as tall as the window with the email at its top', async () => {
    const page = await html()
    const surface = EMAIL_COLOURS.surface
    expect(surface).toBe('#f1eee3')
    const firstTag = (text: string, name: string): string => new RegExp(`<${name}\\b[^>]*>`).exec(text)?.[0] ?? ''
    const styleOf = (tag: string): string[] => (/\sstyle="([^"]*)"/.exec(tag)?.[1] ?? '').split(';')
    const root = firstTag(page, 'html')
    expect(root).toContain(`bgcolor="${surface}"`)
    expect(styleOf(root)).toEqual(expect.arrayContaining([`background-color:${surface}`, 'height:100%']))
    const body = firstTag(page, 'body')
    expect(body).toContain(`bgcolor="${surface}"`)
    expect(styleOf(body)).toEqual(expect.arrayContaining([`background-color:${surface}`, 'height:100%', 'margin:0', 'padding:0']))
    expect(page).not.toContain('lang="en"')
    const inBody = page.slice(page.indexOf('<body'))
    const outer = firstTag(inBody, 'table')
    for (const attribute of ['role="presentation"', 'width="100%"', 'height="100%"', `bgcolor="${surface}"`, 'border="0"', 'cellPadding="0"', 'cellSpacing="0"']) expect(outer).toContain(attribute)
    expect(styleOf(outer)).toEqual(expect.arrayContaining([`background-color:${surface}`, 'height:100%', 'width:100%']))
    const inOuter = inBody.slice(inBody.indexOf(outer) + outer.length)
    const cell = firstTag(inOuter, 'td')
    expect(cell).toContain(`bgcolor="${surface}"`)
    // A cell sets what it holds in its middle unless told otherwise: the email stays at the top of a tall window.
    expect(cell).toContain('valign="top"')
    expect(styleOf(cell)).toEqual(expect.arrayContaining([`background-color:${surface}`, 'vertical-align:top', 'padding:0']))
    expect(cell).not.toMatch(/\salign=/)
    // The email's own 600px table is the cell's one child, exactly as it was.
    const emailTable = `<table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation" style="max-width:600px;width:100%;background-color:${surface}">`
    expect(inOuter.slice(inOuter.indexOf(cell) + cell.length).startsWith(emailTable)).toBe(true)
    expect(page.split(emailTable)).toHaveLength(2)
    expect(page).toMatch(/<\/table><\/td><\/tr><\/tbody><\/table>(?:<!--[^>]*-->)*<\/body><\/html>$/)
    expect(inBody.match(/height="100%"/g)).toHaveLength(1)
  })

  it("the two files for Supabase: Magic Link's has the button, Confirm signup's has none (W92z2); written when SIGN_IN_EMAIL_OUT is set", async () => {
    const files = await templates()
    expect(files.map(({ file, template, subject }) => [file, template, subject])).toEqual([
      ['magic-link.html', 'Magic Link', 'Your sign-in code for The Paddock'],
      ['confirm-signup.html', 'Confirm signup', 'Your sign-in code for The Paddock'],
    ])
    expect(asRead(files[0]?.page ?? '')).toContain(`href="${SIGN_IN_LINK}"`)
    expect(files[1]?.page).toContain(SUPABASE_FIELDS.token)
    expect(files[1]?.page).not.toMatch(/auth\/confirm|TokenHash|RedirectTo/)
    const out = process.env.SIGN_IN_EMAIL_OUT
    if (!out) return
    mkdirSync(out, { recursive: true })
    for (const { file, template, subject, page } of files) writeFileSync(path.join(out, file), `<!-- Supabase template: ${template}. Subject: ${subject} -->\n${page}`)
    writeFileSync(path.join(out, 'subjects.txt'), files.map(({ template, subject }) => `${template}: ${subject}\n`).join(''))
  })
})

// Brief W92z2 item 1a (WQ264; the audit's S-presignup). Supabase sends "Confirm signup" to an address that has never
// signed in: the first time a customer asks for a code, and ALSO when anybody at all signs that address up through
// Supabase's own API with a password of their choosing. The Sign in button in it confirmed that login in one press, for
// a person who had asked for nothing, and the stranger's password then signed in as them. So Confirm signup is the
// sign-in email with the code only: a code does nothing until it is typed where somebody asked to sign in. Magic Link,
// which only an address that has signed in before is sent, keeps its button (the tests above). Migration 050's hook is
// the other half: no sign-in by password at all (server/rules/testing/migration-050.test.ts).
describe('the Confirm signup email (W92z2, WQ264): the code only', () => {
  it("has no Sign in button and no link that signs in: the only link is the wordmark, home, and of Supabase's fields only the code and the site's address", async () => {
    const page = asRead(await confirmSignup())
    expect([...page.matchAll(/<a [^>]*href="([^"]*)"/g)].map(([, href]) => href)).toEqual(['{{ .SiteURL }}'])
    expect(page).not.toMatch(/TokenHash|ConfirmationURL|RedirectTo|auth\/confirm|token_hash/)
    const fields = [...page.matchAll(/\{\{[^}]*\}\}/g)].map(([field]) => field)
    expect([...new Set(fields)].sort()).toEqual([SUPABASE_FIELDS.siteUrl, SUPABASE_FIELDS.token].sort())
    expect(page).not.toContain(SIGN_IN_EMAIL_WORDS.orButton)
    expect(page).not.toMatch(/>Sign in</)
    // No button, so neither of the button's colours.
    expect(page).not.toContain(EMAIL_COLOURS.button)
  })

  it("still shows the code, large, in its box, between the sign-in email's own words in their order; its subject is the sign-in email's", async () => {
    const full = await confirmSignup()
    expect(full).toMatch(/background-color:#e9e6db[^>]*>[\s\S]*?font-size:24px[^>]*>\{\{ \.Token \}\}</)
    expect(CONFIRM_SIGNUP_EMAIL_WORDS).toEqual({
      title: 'Your sign-in code',
      intro: 'Enter this code where you asked to sign in.',
      ignore: 'If you didn’t ask to sign in, you can ignore this email.',
      copyright: '©2026 The Paddock Wellness Club',
    })
    expect(full).toMatch(/display:none[^>]*>Enter this code where you asked to sign in\./)
    const page = full.slice(full.indexOf('<h1'))
    const at = Object.values(CONFIRM_SIGNUP_EMAIL_WORDS).map((words) => page.indexOf(words))
    expect(at.every((index) => index >= 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    const code = page.indexOf(SUPABASE_FIELDS.token)
    expect(code).toBeGreaterThan(at[1] ?? -1)
    expect(code).toBeLessThan(at[2] ?? -1)
    expect(CONFIRM_SIGNUP_SUBJECT).toBe(SIGN_IN_SUBJECT)
  })

  it('is the sign-in email less exactly two blocks, the line "Or sign in with this button." and the button: nothing else of it differs, so the line to ignore it is 32 below the code', async () => {
    const magic = await html()
    const line = blockWith(magic, SIGN_IN_EMAIL_WORDS.orButton)
    const button = blockWith(magic, `href="${SIGN_IN_LINK.replaceAll('&', '&amp;')}"`)
    for (const block of [line, button]) {
      expect(block.startsWith('<table')).toBe(true)
      expect(block.endsWith('</table>')).toBe(true)
      expect(block.indexOf('<table', 1)).toBe(-1)
      expect(magic.split(block)).toHaveLength(2)
    }
    expect(line).not.toBe(button)
    const page = await confirmSignup()
    expect(page).toBe(magic.replace(line, '').replace(button, ''))
    // What is left between the code's box and the last line: Figma's 32, less where the line puts its capitals.
    expect(page).toMatch(/\{\{ \.Token \}\}<\/p><\/td><\/tr><\/tbody><\/table><\/td><\/tr><\/tbody><\/table><table[^>]*><tbody><tr><td style="padding:27\.5px 16px 0;padding-bottom:28px"><p[^>]*>If you didn’t ask to sign in/)
  })
})
