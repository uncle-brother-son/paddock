// Brief W85a item 5 (backend log 9, 27), rebuilt at Level 3 (Wayne, 28 Nov) from Figma 05 Emails "Sign-in code" as he
// updated it: desktop 1322:3780, mobile 1932:39373; Header 1932:39358 (the full "THE paddock WELLNESS CLUB" wordmark,
// no links beside it) and Footer 1932:39368 (the copyright line only). No "Your code" label. Supabase sends it
// (through Resend, its custom SMTP) for two of its templates, with its own Go template fields left in the HTML for it
// to fill: {{ .Token }} (the 6-digit code), {{ .TokenHash }}, {{ .SiteURL }}, {{ .RedirectTo }}. Magic Link is the
// email as drawn (`SignInCodeEmail`); Confirm signup is the same with the code only, no button (W92z2:
// `ConfirmSignupEmail`, below). Each is rendered once to HTML (sign-in-code.test.ts, SIGN_IN_EMAIL_OUT) and pasted into
// Supabase: nothing renders it at run time.
//
// Email clients: inline styles only (no <style> block, so no media queries), tables for layout (react-email's
// Container, Section), solid colours (Outlook has no rgba: Surface/Card and Text/Muted Primary are mixed onto
// Surface/Primary here), the wordmark as a PNG on the site (no client shows an SVG reliably), and the brand fonts named
// first with system fonts after them (they are web fonts: Apple Mail may show them, Gmail and Outlook the fallbacks).
//
// Figma trims every text to its capitals and its baseline, and its gaps are between those (32px between blocks, 16px
// inside the code's card, 12px inside the button). No email client trims text, so each block's padding is Figma's gap
// less where its line puts the capitals and the baseline, measured with the site's fonts (`TRIM` below): what is seen
// between the words is Figma's gap.
import { Button, Container, Head, Heading, Html, Img, Link, Preview, Section, Text } from 'react-email'
import type { CSSProperties, ReactNode } from 'react'

/** Supabase's own template fields, left as they are for Supabase to fill. */
export const SUPABASE_FIELDS = {
  token: '{{ .Token }}',
  tokenHash: '{{ .TokenHash }}',
  siteUrl: '{{ .SiteURL }}',
  redirectTo: '{{ .RedirectTo }}',
} as const

/**
 * The Sign in button's address: the site's link page (W85, docs/url-map.md `/auth/confirm?token_hash=&next=`), which
 * signs in only when its own button is pressed, so a mail scanner opening the link can't use it up. `next` is the page
 * they were on: W85 passes it to Supabase as `emailRedirectTo` (an address on this site, in Supabase's allowed redirect
 * URLs), and the link page goes there only when it is a path on this site.
 */
export const SIGN_IN_LINK = `${SUPABASE_FIELDS.siteUrl}/auth/confirm?token_hash=${SUPABASE_FIELDS.tokenHash}&type=email&next=${SUPABASE_FIELDS.redirectTo}`

/** The subject line for both templates (Figma draws none). The code itself stays out of the subject. */
export const SIGN_IN_SUBJECT = 'Your sign-in code for The Paddock'

/** Figma's words, in its order. */
export const SIGN_IN_EMAIL_WORDS = {
  title: 'Your sign-in code',
  intro: 'Enter this code where you asked to sign in.',
  orButton: 'Or sign in with this button.',
  button: 'Sign in',
  ignore: 'If you didn’t ask to sign in, you can ignore this email.',
  copyright: '©2026 The Paddock Wellness Club',
} as const

/** W92z2 (WQ264): Confirm signup's words: the sign-in email's own, less the line about its button and the button's. */
export const CONFIRM_SIGNUP_EMAIL_WORDS = {
  title: SIGN_IN_EMAIL_WORDS.title,
  intro: SIGN_IN_EMAIL_WORDS.intro,
  ignore: SIGN_IN_EMAIL_WORDS.ignore,
  copyright: SIGN_IN_EMAIL_WORDS.copyright,
} as const

/** Confirm signup's subject: the sign-in email's. To the reader it is the same email: their sign-in code. */
export const CONFIRM_SIGNUP_SUBJECT = SIGN_IN_SUBJECT

/**
 * The wordmark (Figma's Header: "THE paddock WELLNESS CLUB", drawn 283.6 by 34.4) on the site, as a PNG three times its
 * size (852 by 105) for sharp screens, drawn at 284 by 35. Made from Figma's own asset. The older, shorter logo
 * (`paddock-logo.png`) stays on the site for the template Supabase holds until this one is pasted in.
 */
export const EMAIL_WORDMARK = { path: '/email/paddock-wordmark.png', width: 284, height: 35 } as const

/** Figma's variables, as solid colours. */
export const EMAIL_COLOURS = {
  /** Surface/Primary. */
  surface: '#f1eee3',
  /** Text/Primary. */
  text: '#222222',
  /** Surface/Card, rgba(34,34,34,0.04), mixed onto Surface/Primary. */
  card: '#e9e6db',
  /** Text/Muted Primary, rgba(34,34,34,0.65), mixed onto Surface/Primary. */
  muted: '#6a6966',
  /** Surface/Secondary (the button). */
  button: '#193028',
  /** Text/Secondary (the button's words). */
  buttonText: '#f1eee3',
} as const

/** What a mail client reads where it drops an element's style: the old attributes (React's types name `bgcolor` for a table only). */
const FILLED = { bgcolor: EMAIL_COLOURS.surface } as const
const AS_TALL_AS_THE_WINDOW = { height: '100%' } as const

/**
 * Brief W90d2 item 5 (WQ176): the outside of every email, this one's and the checkout's (parts.tsx, `EmailFrame`). It
 * fills the mail window with the email's background, Surface/Primary, however short the email is: Apple Mail showed
 * white under a short one. A mail client takes a background from different places, so the colour is in each of them:
 *  - on <html> and on <body>, as a style and as `bgcolor`, each as tall as the window;
 *  - on one outer table, the only thing drawn in the body: as wide and as tall as the window, the colour on it and on
 *    its one cell as a style and as `bgcolor`. The cell holds the email at its top (a cell sets what it holds in its
 *    middle otherwise). A table's 100% is of <body>'s height, so in a client that keeps neither <html>'s nor <body>'s
 *    the table is as tall as the email and no taller: it still paints the email's whole width.
 * It stands where react-email's Body did, which can give <body> a colour but no height, and whose own table is only
 * as tall as the email. As there, the cell says the page's direction and language again, for a client that turns
 * <body> into something else.
 *
 * The email itself is `children`, in the 600px table it has always had: nothing of how it looks changes.
 */
export function EmailWindow({ preview, children }: { preview: string; children: ReactNode }) {
  const colour = EMAIL_COLOURS.surface
  return (
    <Html lang="en-GB" {...FILLED} style={{ backgroundColor: colour, height: '100%' }}>
      <Head />
      <Preview>{preview}</Preview>
      <body dir="ltr" lang="en-GB" {...FILLED} style={{ backgroundColor: colour, height: '100%', margin: 0, padding: 0 }}>
        <table border={0} width="100%" cellPadding="0" cellSpacing="0" role="presentation" {...AS_TALL_AS_THE_WINDOW} bgcolor={colour} style={{ width: '100%', height: '100%', backgroundColor: colour }}>
          <tbody>
            <tr>
              <td dir="ltr" lang="en-GB" valign="top" {...FILLED} style={{ backgroundColor: colour, verticalAlign: 'top', padding: 0 }}>
                <Container style={{ maxWidth: '600px', width: '100%', backgroundColor: colour }}>{children}</Container>
              </td>
            </tr>
          </tbody>
        </table>
      </body>
    </Html>
  )
}

/**
 * The serif after GT Sectra Fine is Times New Roman, not Georgia (W92x, Wayne, 7 Dec): Georgia's digits are old-style
 * and its file has no lining ones (no `lnum`), so the sign-in code and the headings' figures dropped below the baseline
 * for every reader without the GT fonts. Times New Roman's digits sit on the baseline.
 */
const SERIF = "'GT Sectra Fine', 'Times New Roman', serif"
const SANS = "'GT America', 'Helvetica Neue', Helvetica, Arial, sans-serif"

/**
 * Numbers on the baseline (W92x, WQ217), on every text style of every email, as the site sets it once on its body:
 * Figma's GT Sectra styles set Numbers to lining and proportional, and GT Sectra Fine's own digits are old-style. GT
 * Sectra shows only where the reader's machine has the GT fonts installed (no email loads a web font), in a client that
 * keeps the inline style (Apple Mail, and webmail in a browser). Times New Roman's and Helvetica's digits already sit on
 * the baseline; Helvetica Neue's are tabular until this makes them proportional, as GT America's are.
 */
export const EMAIL_NUMBERS = 'lining-nums proportional-nums'

/**
 * Figma's text styles, each with a line height (H1 and Label 100%, Copy 1.4 as Figma's) and where that line puts the
 * capitals: `top` from the line's top to the cap top, `bottom` from the baseline to the line's bottom, in px, measured
 * with GT Sectra Fine and GT America (rounded to the half pixel).
 */
const TRIM = {
  h1: { top: 4, bottom: 3 },
  copy12: { top: 4.5, bottom: 4 },
  label12: { top: 2, bottom: 1.5 },
  label10: { top: 1.5, bottom: 1.5 },
} as const

const h1: CSSProperties = { fontFamily: SERIF, fontVariantNumeric: EMAIL_NUMBERS, fontWeight: 400, fontSize: '24px', lineHeight: '24px', letterSpacing: '0.6px', color: EMAIL_COLOURS.text, margin: 0 }
const copy12: CSSProperties = { fontFamily: SANS, fontVariantNumeric: EMAIL_NUMBERS, fontWeight: 400, fontSize: '12px', lineHeight: '17px', color: EMAIL_COLOURS.text, margin: 0 }
const label12: CSSProperties = { fontFamily: SANS, fontVariantNumeric: EMAIL_NUMBERS, fontWeight: 500, fontSize: '12px', lineHeight: '12px', letterSpacing: '0.3px', textTransform: 'uppercase', margin: 0, textDecoration: 'none' }
const label10: CSSProperties = { fontFamily: SANS, fontVariantNumeric: EMAIL_NUMBERS, fontWeight: 500, fontSize: '10px', lineHeight: '10px', letterSpacing: '0.3px', textTransform: 'uppercase', color: EMAIL_COLOURS.muted, margin: 0 }

/** Figma's gaps: 32 between blocks and round the content, the grid margin 16 at each side. */
const GAP = 32
const MARGIN = 16
const px = (value: number): string => `${value}px`

/** A block of the content with the space above it that Figma's gap leaves once the line's own space is taken off. */
const gapAbove = (above: number): CSSProperties => ({ padding: `${px(above)} ${px(MARGIN)} 0` })

/** `button`: false leaves out the line "Or sign in with this button." and the button (Confirm signup, below). */
export function SignInCodeEmail({ button = true }: { button?: boolean }) {
  const site = SUPABASE_FIELDS.siteUrl
  return (
    // W90d2 (WQ176): the outside is every email's (EmailWindow, above): the background fills the mail window.
    <EmailWindow preview={SIGN_IN_EMAIL_WORDS.intro}>
      {/* Header (1932:39358): the wordmark alone. Figma's header is 89px: 32 above and below a 25px box the 34.4px
          wordmark overflows evenly, so 27 + 35 + 27 here. */}
      <Section style={{ padding: `27px ${px(MARGIN)}` }}>
        <Link href={site}>
          <Img src={`${site}${EMAIL_WORDMARK.path}`} width={String(EMAIL_WORDMARK.width)} height={String(EMAIL_WORDMARK.height)} alt="The Paddock Wellness Club" style={{ display: 'block', border: 0 }} />
        </Link>
      </Section>

      {/* The content (32 round it and between its blocks). */}
      <Section style={gapAbove(GAP - TRIM.h1.top)}>
        <Heading as="h1" style={h1}>
          {SIGN_IN_EMAIL_WORDS.title}
        </Heading>
      </Section>
      <Section style={gapAbove(GAP - TRIM.h1.bottom - TRIM.copy12.top)}>
        <Text style={copy12}>{SIGN_IN_EMAIL_WORDS.intro}</Text>
      </Section>
      {/* The code in H1's size on Surface/Card, 16 round it, 4px corners. */}
      <Section style={gapAbove(GAP - TRIM.copy12.bottom)}>
        <Section style={{ backgroundColor: EMAIL_COLOURS.card, borderRadius: '4px' }}>
          <Text style={{ ...h1, padding: `${px(16 - TRIM.h1.top)} 16px ${px(16 - TRIM.h1.bottom)}` }}>{SUPABASE_FIELDS.token}</Text>
        </Section>
      </Section>
      {button && (
        <Section style={gapAbove(GAP - TRIM.copy12.top)}>
          <Text style={copy12}>{SIGN_IN_EMAIL_WORDS.orButton}</Text>
        </Section>
      )}
      {/* Button Type=primary: 32 each side, 12 above and below its words, 4px corners. */}
      {button && (
        <Section style={gapAbove(GAP - TRIM.copy12.bottom)}>
          <Button
            href={SIGN_IN_LINK}
            style={{ ...label12, color: EMAIL_COLOURS.buttonText, backgroundColor: EMAIL_COLOURS.button, borderRadius: '4px', padding: `${px(12 - TRIM.label12.top)} 32px ${px(12 - TRIM.label12.bottom)}`, display: 'inline-block' }}
          >
            {SIGN_IN_EMAIL_WORDS.button}
          </Button>
        </Section>
      )}
      {/* The last line: 32 below the button, or below the code's box where there is no button (as the change-of-email
          email, email-change-code.tsx, which is this email less its button too). */}
      <Section style={{ ...gapAbove(GAP - TRIM.copy12.top), paddingBottom: px(GAP - TRIM.copy12.bottom) }}>
        <Text style={copy12}>{SIGN_IN_EMAIL_WORDS.ignore}</Text>
      </Section>

      {/* Footer (1932:39368): the copyright line alone, in Label 10, Text/Muted Primary, 32 above and below. */}
      <Section style={{ padding: `${px(GAP - TRIM.label10.top)} ${px(MARGIN)} ${px(GAP - TRIM.label10.bottom)}` }}>
        <Text style={label10}>{SIGN_IN_EMAIL_WORDS.copyright}</Text>
      </Section>
    </EmailWindow>
  )
}

/**
 * Brief W92z2 item 1a (WQ264; the audit's S-presignup): Supabase's "Confirm signup" template: the sign-in email with
 * the code only.
 *
 * Supabase sends Confirm signup to an address that has never signed in. That is a customer asking for a code for the
 * first time, and it is also anybody at all signing that address up through Supabase's own API, with a password of
 * their choosing. A Sign in button there confirmed the login in one press by a person who had asked for nothing, and
 * the stranger's password then signed in as them. A code does nothing until it is typed where somebody asked to sign
 * in, so this email shows the code and has no button and no link that signs in. Magic Link, which only an address that
 * has signed in before is sent, keeps the button (`SignInCodeEmail`). The other half is migration 050's hook, which
 * refuses every sign-in by password.
 *
 * Figma draws no such email: it is the drawn one less two blocks, laid out as the change-of-email email already is.
 */
export function ConfirmSignupEmail() {
  return <SignInCodeEmail button={false} />
}

export default SignInCodeEmail
