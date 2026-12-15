import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { render } from 'react-email'
import { describe, expect, it } from 'vitest'
import { RESET_PASSWORD_EMAIL_WORDS, RESET_PASSWORD_SUBJECT, RESET_PASSWORD_TEMPLATE, ResetPasswordEmail } from './reset-password'
import { EMAIL_COLOURS, EMAIL_WORDMARK, SUPABASE_FIELDS } from './sign-in-code'

// Brief W92z2 item 1c (the audit's N-reset-email): Supabase's "Reset Password" template. Nothing on the site uses a
// password, but Supabase's own API sends this email to any address anybody gives it (POST /auth/v1/recover), from the
// club's sender. No brief had set it, so it was Supabase's own words with a link that signs the reader in. Now it is the
// club's words, and it has no link and no code: there is no password to reset. With RESET_PASSWORD_TEMPLATE_OUT=<folder>
// set, the file is written there for Wayne to paste into Supabase (Authentication > Emails), with its subject line at
// the top as a comment to copy into the Subject box.

const html = async (): Promise<string> => render(createElement(ResetPasswordEmail))
/** The HTML with `&amp;` read back as `&`, as a browser reads an attribute. */
const asRead = (text: string) => text.replaceAll('&amp;', '&')

describe('the Reset Password email (W92z2, N-reset-email)', () => {
  it("has no link that signs in or resets anything, no button and no code: the only link is the wordmark, home, and of Supabase's fields only the site's address", async () => {
    const page = asRead(await html())
    expect([...page.matchAll(/<a [^>]*href="([^"]*)"/g)].map(([, href]) => href)).toEqual(['{{ .SiteURL }}'])
    expect(page).not.toMatch(/TokenHash|ConfirmationURL|RedirectTo|auth\/confirm|token_hash|\{\{ *\.Token/)
    const fields = [...page.matchAll(/\{\{[^}]*\}\}/g)].map(([field]) => field)
    expect([...new Set(fields)]).toEqual([SUPABASE_FIELDS.siteUrl])
    // No button and no box for a code, so neither's colour.
    expect(page).not.toContain(EMAIL_COLOURS.button)
    expect(page).not.toContain(EMAIL_COLOURS.card)
  })

  it('names no address: whoever reads it is told nothing about an account', async () => {
    const page = await html()
    expect(page).not.toMatch(/\{\{ *\.Email *\}\}|\{\{ *\.NewEmail *\}\}|\{\{ *\.Data/)
    expect(page).not.toContain('@')
  })

  it('the words (drafts for Wayne), in their order: no password is used, how to sign in, and the line to ignore it', async () => {
    expect(RESET_PASSWORD_SUBJECT).toBe('You don’t need a password for The Paddock')
    expect(RESET_PASSWORD_EMAIL_WORDS).toEqual({
      title: 'You don’t need a password',
      intro: 'We were asked to reset a password for this email address. The Paddock doesn’t use passwords, so there’s nothing to reset.',
      how: 'To sign in, enter your email on our website and we’ll email you a code.',
      ignore: 'If you didn’t ask for this, you can ignore this email.',
      copyright: '©2026 The Paddock Wellness Club',
    })
    // From the heading on: the inbox preview line (hidden, before it) repeats the intro.
    const full = await html()
    expect(full).toMatch(/display:none[^>]*>We were asked to reset a password for this email address\./)
    const page = full.slice(full.indexOf('<h1'))
    const at = Object.values(RESET_PASSWORD_EMAIL_WORDS).map((words) => page.indexOf(words))
    expect(at.every((index) => index >= 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    expect(RESET_PASSWORD_SUBJECT).not.toMatch(/\{\{/)
    // Curly apostrophes only, as every word a customer reads.
    expect(Object.values(RESET_PASSWORD_EMAIL_WORDS).join(' ') + RESET_PASSWORD_SUBJECT).not.toContain("'")
  })

  it('works in mail clients: inline styles only (no <style> block, no class), solid colours, the wordmark as a PNG with its size, no script', async () => {
    const page = await html()
    expect(page).not.toMatch(/<style|<script|<link |class="|rgba\(|var\(--/)
    for (const colour of [EMAIL_COLOURS.surface, EMAIL_COLOURS.text, EMAIL_COLOURS.muted]) expect(page).toContain(colour)
    expect(page).toContain('lang="en-GB"')
    expect(page).not.toContain('lang="en"')
    expect(page).toContain(`src="{{ .SiteURL }}${EMAIL_WORDMARK.path}"`)
    expect(page).toMatch(/<img[^>]*width="284"[^>]*height="35"|<img[^>]*height="35"[^>]*width="284"/)
  })

  it("the sign-in email's gaps between the words: 32 between blocks, less where each line puts its capitals; the copyright line alone in the footer", async () => {
    const page = await html()
    // The heading's capitals 32 below the header (its line puts them 4 down), the intro 32 below the heading's baseline.
    expect(page).toMatch(/padding:28px 16px 0(?:px)?"[^>]*>[\s\S]*?<h1/)
    expect(page).toMatch(/padding:24\.5px 16px 0(?:px)?"[^>]*>[\s\S]*?We were asked/)
    // Each line of copy 32 below the one before (a line's baseline is 4 above its bottom, its capitals 4.5 below its top).
    expect(page).toMatch(/padding:23\.5px 16px 0(?:px)?"[^>]*>[\s\S]*?To sign in, enter your email/)
    // The line to ignore it: 32 below, and 32 above the footer.
    expect(page).toMatch(/padding:23\.5px 16px 28px"[^>]*>[\s\S]*?If you didn’t ask for this/)
    const footer = page.slice(page.indexOf(RESET_PASSWORD_EMAIL_WORDS.ignore))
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

  it('writes the template for Supabase when RESET_PASSWORD_TEMPLATE_OUT is set', async () => {
    expect(RESET_PASSWORD_TEMPLATE).toEqual({ name: 'Reset Password', file: 'reset-password.html' })
    const out = process.env.RESET_PASSWORD_TEMPLATE_OUT
    if (!out) return
    mkdirSync(out, { recursive: true })
    const page = await html()
    writeFileSync(path.join(out, RESET_PASSWORD_TEMPLATE.file), `<!-- Supabase template: ${RESET_PASSWORD_TEMPLATE.name}. Subject: ${RESET_PASSWORD_SUBJECT} -->\n${page}`)
    writeFileSync(path.join(out, 'reset-password-subject.txt'), `${RESET_PASSWORD_TEMPLATE.name}: ${RESET_PASSWORD_SUBJECT}\n`)
  })
})
