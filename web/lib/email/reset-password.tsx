// Brief W92z2 item 1c (the audit's N-reset-email): Supabase's "Reset Password" template. Nothing on the site uses a
// password (sign-in is a 6-digit code by email, and migration 050's hook refuses a sign-in by password), but Supabase's
// own API sends this email to any address anybody gives it (POST /auth/v1/recover, open whenever its Email provider is
// on), from the club's sender. No brief had set the template, so the reader got Supabase's own words and a link that
// signed them in. Figma draws no such email: it is the sign-in email's frame (sign-in-code.tsx, Figma 05 Emails "Sign-in
// code") with words only: the same header, three lines of copy, the same footer. Like the sign-in email it is rendered
// once to HTML (reset-password.test.ts, RESET_PASSWORD_TEMPLATE_OUT) and pasted into Supabase: nothing renders it at run
// time.
//
// What it leaves out, on purpose:
//  - a link or a button ({{ .ConfirmationURL }}, {{ .TokenHash }}) and the code ({{ .Token }}): there is no password to
//    reset, and nobody asked for it on the site, so nothing in it signs anyone in. Of Supabase's fields it names the
//    site's address alone (the wordmark's link home and its picture).
//  - the address ({{ .Email }}): it is read at that address, and says nothing about whether an account is there.
import { Text } from 'react-email'
import { between, Block, EmailFrame, SHARED_WORDS, TEXT, Title, TRIM } from './parts'
import { SUPABASE_FIELDS } from './sign-in-code'

/** Supabase's own name for the template (Authentication > Emails), and the file it is written to for pasting. */
export const RESET_PASSWORD_TEMPLATE = { name: 'Reset Password', file: 'reset-password.html' } as const

/** The subject line (a draft for Wayne). */
export const RESET_PASSWORD_SUBJECT = 'You don’t need a password for The Paddock'

/** The words, in their order (drafts for Wayne: Figma draws no such email). The last line is the sign-in email's, for this. */
export const RESET_PASSWORD_EMAIL_WORDS = {
  title: 'You don’t need a password',
  intro: 'We were asked to reset a password for this email address. The Paddock doesn’t use passwords, so there’s nothing to reset.',
  how: 'To sign in, enter your email on our website and we’ll email you a code.',
  ignore: 'If you didn’t ask for this, you can ignore this email.',
  copyright: SHARED_WORDS.copyright,
} as const

export function ResetPasswordEmail() {
  return (
    // The header (the wordmark, a link home) and the footer (the copyright line) are every email's (parts.tsx).
    <EmailFrame site={SUPABASE_FIELDS.siteUrl} preview={RESET_PASSWORD_EMAIL_WORDS.intro}>
      <Title>{RESET_PASSWORD_EMAIL_WORDS.title}</Title>
      <Block top={between('h1', 'copy12')}>
        <Text style={TEXT.copy12}>{RESET_PASSWORD_EMAIL_WORDS.intro}</Text>
      </Block>
      {/* Each line of copy is a block of its own, 32 below the one before, as the sign-in email's blocks are. */}
      <Block top={between('copy12', 'copy12')}>
        <Text style={TEXT.copy12}>{RESET_PASSWORD_EMAIL_WORDS.how}</Text>
      </Block>
      {/* The content's last block: 32 above the footer. */}
      <Block top={between('copy12', 'copy12')} bottom={32 - TRIM.copy12.bottom}>
        <Text style={TEXT.copy12}>{RESET_PASSWORD_EMAIL_WORDS.ignore}</Text>
      </Block>
    </EmailFrame>
  )
}

export default ResetPasswordEmail
