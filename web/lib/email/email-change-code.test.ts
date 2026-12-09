import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { render } from 'react-email'
import { describe, expect, it } from 'vitest'
import { EMAIL_CHANGE_EMAIL_WORDS, EMAIL_CHANGE_SUBJECT, EMAIL_CHANGE_TEMPLATE, EmailChangeCodeEmail } from './email-change-code'
import { EMAIL_COLOURS, EMAIL_WORDMARK, SignInCodeEmail, SUPABASE_FIELDS } from './sign-in-code'

// Brief W92j (WQ238): the email Supabase sends to the NEW address when a customer changes their email on Personal info:
// its "Change email address" template, showing the 6-digit code. With CHANGE_EMAIL_TEMPLATE_OUT=<folder> set, the file
// is written there for Wayne to paste into Supabase (Authentication > Emails), with its subject line at the top as a
// comment to copy into the Subject box.

const html = async (): Promise<string> => render(createElement(EmailChangeCodeEmail))
const signIn = async (): Promise<string> => render(createElement(SignInCodeEmail))
/** The HTML with `&amp;` read back as `&`, as a browser reads an attribute. */
const asRead = (text: string) => text.replaceAll('&amp;', '&')
/** The code's own box: the table drawn on Surface/Card. */
const boxOf = (page: string): string => /<table[^>]*background-color:#e9e6db[^>]*>[\s\S]*?<\/table>/.exec(page)?.[0] ?? ''

describe('the change-of-email code email (W92j, WQ238)', () => {
  it("leaves Supabase's code for Supabase, large, in the sign-in email's own box, and names no other field of Supabase's but the site's address", async () => {
    const page = asRead(await html())
    expect(page).toContain(SUPABASE_FIELDS.token)
    // The code in the H1 size (24px), in its own box: the very box the sign-in email draws its code in.
    expect(page).toMatch(/background-color:#e9e6db[^>]*>[\s\S]*?font-size:24px[^>]*>\{\{ \.Token \}\}</)
    expect(boxOf(page)).not.toBe('')
    expect(boxOf(page)).toBe(boxOf(asRead(await signIn())))
    // No other Go template text: nothing Supabase would refuse or fill wrongly.
    const fields = [...page.matchAll(/\{\{[^}]*\}\}/g)].map(([field]) => field)
    expect([...new Set(fields)].sort()).toEqual([SUPABASE_FIELDS.siteUrl, SUPABASE_FIELDS.token].sort())
  })

  it('has no link that confirms the change and no button: the code is typed on Personal info, where the record, Stripe and the old address then follow; the only link is the wordmark, home', async () => {
    const page = asRead(await html())
    expect([...page.matchAll(/<a [^>]*href="([^"]*)"/g)].map(([, href]) => href)).toEqual(['{{ .SiteURL }}'])
    expect(page).not.toMatch(/TokenHash|ConfirmationURL|RedirectTo|auth\/confirm/)
  })

  it('names neither address: whoever reads it at the new address is never told the account’s old one', async () => {
    const page = await html()
    expect(page).not.toMatch(/\{\{ *\.Email *\}\}|\{\{ *\.NewEmail *\}\}|\{\{ *\.Data/)
    expect(page).not.toContain('@')
  })

  it('the words (drafts for Wayne), in their order, and the line to ignore it', async () => {
    expect(EMAIL_CHANGE_SUBJECT).toBe('Confirm your new email address for The Paddock')
    expect(EMAIL_CHANGE_EMAIL_WORDS).toEqual({
      title: 'Confirm your new email',
      intro: 'Enter this code where you asked to change your email.',
      ignore: 'If you didn’t ask to change your email, you can ignore this email.',
      copyright: '©2026 The Paddock Wellness Club',
    })
    // From the heading on: the inbox preview line (hidden, before it) repeats the intro.
    const full = await html()
    expect(full).toMatch(/display:none[^>]*>Enter this code where you asked to change your email\./)
    const page = full.slice(full.indexOf('<h1'))
    const at = Object.values(EMAIL_CHANGE_EMAIL_WORDS).map((words) => page.indexOf(words))
    expect(at.every((index) => index >= 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    // The code is between the intro and the line to ignore it. The subject never holds it.
    const code = page.indexOf(SUPABASE_FIELDS.token)
    expect(code).toBeGreaterThan(at[1] ?? -1)
    expect(code).toBeLessThan(at[2] ?? -1)
    expect(EMAIL_CHANGE_SUBJECT).not.toMatch(/\{\{/)
    // Curly apostrophes only, as every word a customer reads.
    expect(Object.values(EMAIL_CHANGE_EMAIL_WORDS).join(' ') + EMAIL_CHANGE_SUBJECT).not.toContain("'")
  })

  it('works in mail clients: inline styles only (no <style> block, no class), solid colours, the wordmark as a PNG with its size, no script', async () => {
    const page = await html()
    expect(page).not.toMatch(/<style|<script|<link |class="|rgba\(|var\(--/)
    for (const colour of [EMAIL_COLOURS.surface, EMAIL_COLOURS.text, EMAIL_COLOURS.card, EMAIL_COLOURS.muted]) expect(page).toContain(colour)
    // No button, so neither of the button's colours.
    expect(page).not.toContain(EMAIL_COLOURS.button)
    expect(page).toContain('lang="en-GB"')
    expect(page).not.toContain('lang="en"')
    expect(page).toContain(`src="{{ .SiteURL }}${EMAIL_WORDMARK.path}"`)
    expect(page).toMatch(/<img[^>]*width="284"[^>]*height="35"|<img[^>]*height="35"[^>]*width="284"/)
  })

  it("the sign-in email's gaps between the words: 32 between blocks, less where each line puts its capitals; the copyright line alone in the footer", async () => {
    const page = await html()
    // The heading's capitals 32 below the header (its line puts them 4 down), the intro 32 below the heading's baseline.
    expect(page).toMatch(/padding:28px 16px 0(?:px)?"[^>]*>[\s\S]*?<h1/)
    expect(page).toMatch(/padding:24\.5px 16px 0(?:px)?"[^>]*>[\s\S]*?Enter this code/)
    // The code: 16 round it inside its card, the card 32 below the intro's baseline.
    expect(page).toMatch(/padding:28px 16px 0(?:px)?"[^>]*>[\s\S]*?background-color:#e9e6db/)
    expect(page).toContain('padding:12px 16px 13px')
    // The line to ignore it: 32 below the card and 32 above the footer.
    expect(page).toMatch(/padding:27\.5px 16px 28px"[^>]*>[\s\S]*?If you didn’t ask/)
    const footer = page.slice(page.indexOf(EMAIL_CHANGE_EMAIL_WORDS.ignore))
    expect(footer).toMatch(/font-size:10px[^>]*>©2026 The Paddock Wellness Club</)
    expect(footer).toContain(`color:${EMAIL_COLOURS.muted}`)
  })

  it('fills the mail window as every email does: the colour on <html> and <body> as a style and as bgcolor, one outer table as tall as the window', async () => {
    const page = await html()
    const surface = EMAIL_COLOURS.surface
    const firstTag = (text: string, name: string): string => new RegExp(`<${name}\\b[^>]*>`).exec(text)?.[0] ?? ''
    for (const name of ['html', 'body']) {
      const tag = firstTag(page, name)
      expect(tag).toContain(`bgcolor="${surface}"`)
      expect(tag).toContain(`background-color:${surface}`)
      expect(tag).toContain('height:100%')
    }
    const inBody = page.slice(page.indexOf('<body'))
    expect(inBody.match(/height="100%"/g)).toHaveLength(1)
    expect(page).toMatch(/<\/table><\/td><\/tr><\/tbody><\/table>(?:<!--[^>]*-->)*<\/body><\/html>$/)
  })

  it('writes the template for Supabase when CHANGE_EMAIL_TEMPLATE_OUT is set', async () => {
    expect(EMAIL_CHANGE_TEMPLATE).toEqual({ name: 'Change email address', file: 'change-email-address.html' })
    const out = process.env.CHANGE_EMAIL_TEMPLATE_OUT
    if (!out) return
    mkdirSync(out, { recursive: true })
    const page = await html()
    writeFileSync(path.join(out, EMAIL_CHANGE_TEMPLATE.file), `<!-- Supabase template: ${EMAIL_CHANGE_TEMPLATE.name}. Subject: ${EMAIL_CHANGE_SUBJECT} -->\n${page}`)
    writeFileSync(path.join(out, 'subject.txt'), `${EMAIL_CHANGE_TEMPLATE.name}: ${EMAIL_CHANGE_SUBJECT}\n`)
  })
})
