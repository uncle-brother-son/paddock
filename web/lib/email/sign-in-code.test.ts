import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { render } from 'react-email'
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { EMAIL_COLOURS, EMAIL_WORDMARK, SIGN_IN_EMAIL_WORDS, SIGN_IN_LINK, SIGN_IN_SUBJECT, SignInCodeEmail, SUPABASE_FIELDS } from './sign-in-code'

// Brief W85a item 5: the sign-in email as Supabase is given it. One HTML for both of Supabase's templates (Magic Link
// and Confirm signup). With SIGN_IN_EMAIL_OUT=<folder> set, the two files are written there for Wayne to paste into
// Supabase (Authentication > Emails), each with its subject line at the top as a comment to copy into the Subject box.

const html = async (): Promise<string> => render(createElement(SignInCodeEmail))
/** The HTML with `&amp;` read back as `&`, as a browser reads an attribute. */
const asRead = (text: string) => text.replaceAll('&amp;', '&')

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

  it('writes the two templates for Supabase when SIGN_IN_EMAIL_OUT is set', async () => {
    const out = process.env.SIGN_IN_EMAIL_OUT
    if (!out) return
    mkdirSync(out, { recursive: true })
    const page = await html()
    for (const [file, template] of [
      ['magic-link.html', 'Magic Link'],
      ['confirm-signup.html', 'Confirm signup'],
    ] as const) {
      writeFileSync(path.join(out, file), `<!-- Supabase template: ${template}. Subject: ${SIGN_IN_SUBJECT} -->\n${page}`)
    }
    writeFileSync(path.join(out, 'subjects.txt'), `Magic Link: ${SIGN_IN_SUBJECT}\nConfirm signup: ${SIGN_IN_SUBJECT}\n`)
  })
})
