// Brief W92j (WQ238): the email Supabase sends to the NEW address when a customer changes their email on Personal info:
// Supabase's "Change email address" template. With "Secure email change" off in Supabase it is the only email Supabase
// sends for a change (the notice to the old address is the Worker's own, `email_changed_notice`). Figma draws none, so
// it is the sign-in email (sign-in-code.tsx, Figma 05 Emails "Sign-in code") less its button: the same header, the code
// in the same box, a line to ignore it, the same footer. Like the sign-in email it is rendered once to HTML
// (email-change-code.test.ts, CHANGE_EMAIL_TEMPLATE_OUT) and pasted into Supabase: nothing renders it at run time.
//
// What it leaves out, on purpose:
//  - a link or a button that confirms the change. The code is typed into the popup on Personal info, which then asks
//    the Worker to make the record, Stripe and the old address follow (POST /api/v1/customer/email/sync); the site's
//    link page (/auth/confirm) signs in only. So of Supabase's fields it names the code and the site's address alone.
//  - either address ({{ .Email }}, {{ .NewEmail }}). It is read at the new address, which may be a stranger's when the
//    address was mistyped: it never tells them the account's own.
import { Section, Text } from 'react-email'
import { between, Block, EmailFrame, px, SHARED_WORDS, TEXT, Title, TRIM } from './parts'
import { EMAIL_COLOURS, SUPABASE_FIELDS } from './sign-in-code'

/** Supabase's own name for the template (Authentication > Emails), and the file it is written to for pasting. */
export const EMAIL_CHANGE_TEMPLATE = { name: 'Change email address', file: 'change-email-address.html' } as const

/** The subject line (a draft for Wayne). The code itself stays out of the subject, as the sign-in email's. */
export const EMAIL_CHANGE_SUBJECT = 'Confirm your new email address for The Paddock'

/** The words, in their order (drafts for Wayne: Figma draws no such email). The intro and the last line are the sign-in email's, for a change of email. */
export const EMAIL_CHANGE_EMAIL_WORDS = {
  title: 'Confirm your new email',
  intro: 'Enter this code where you asked to change your email.',
  ignore: 'If you didn’t ask to change your email, you can ignore this email.',
  copyright: SHARED_WORDS.copyright,
} as const

export function EmailChangeCodeEmail() {
  return (
    // The header (the wordmark, a link home) and the footer (the copyright line) are every email's (parts.tsx).
    <EmailFrame site={SUPABASE_FIELDS.siteUrl} preview={EMAIL_CHANGE_EMAIL_WORDS.intro}>
      <Title>{EMAIL_CHANGE_EMAIL_WORDS.title}</Title>
      <Block top={between('h1', 'copy12')}>
        <Text style={TEXT.copy12}>{EMAIL_CHANGE_EMAIL_WORDS.intro}</Text>
      </Block>
      {/* The code in H1's size on Surface/Card, 16 round it, 4px corners: the sign-in email's box. */}
      <Block top={32 - TRIM.copy12.bottom}>
        <Section style={{ backgroundColor: EMAIL_COLOURS.card, borderRadius: '4px' }}>
          <Text style={{ ...TEXT.h1, padding: `${px(16 - TRIM.h1.top)} 16px ${px(16 - TRIM.h1.bottom)}` }}>{SUPABASE_FIELDS.token}</Text>
        </Section>
      </Block>
      {/* The content's last block: 32 below the card, 32 above the footer. */}
      <Block top={32 - TRIM.copy12.top} bottom={32 - TRIM.copy12.bottom}>
        <Text style={TEXT.copy12}>{EMAIL_CHANGE_EMAIL_WORDS.ignore}</Text>
      </Block>
    </EmailFrame>
  )
}

export default EmailChangeCodeEmail
