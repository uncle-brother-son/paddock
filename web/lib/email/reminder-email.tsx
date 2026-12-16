// Brief W92p item 1 (WQ261): the booking reminder, 24 hours before a session or an event, to its booker and to each guest
// with an email. Figma 05 Emails draws no reminder (read 14 Dec 2026), so it is built from the nearest drawn email, the
// Guest waiver invite (desktop 1218:343, mobile 1218:352), with its parts and its spacing: the title, a Copy 14 intro, the
// session (its name in Label 12, as every booking email since W94a), then the waiver still to sign with SIGN WAIVER (or
// the booker's VIEW YOUR BOOKING), Before you arrive, Find us (the address and the map link) and the help line. A guest's
// has one more line under the help line: "Don't send me reminders", a link to their own page that stops them. The words
// are the lead's drafts for Wayne (none is drawn): the W92p report lists them under "Needs Wayne's eye".
// W105b: a guest's waiver reminder is this email too, with its own title and opening and a label over its waiver line.
//
// The template is given its words and figures (compose.ts): when the session is ("10:00 - Friday 20 November - 60 min")
// is written with the site's one formatter, as the waiver emails' is.
import { Link, Text } from 'react-email'
import { BeforeYouArrive, between, Block, EmailButton, EmailFrame, FindUs, HelpLine, Lines, NamedLines, SectionTitle, SHARED_WORDS, TEXT, Title, TRIM } from './parts'
import { WAIVER_EMAIL_WORDS } from './waiver-emails'

/** W105 (item 2): one that goes on the day itself says so. */
const dayOf = (today: boolean): string => (today ? 'today' : 'tomorrow')

/** The lead's drafts (WQ139's way: Wayne approves them on the preview). */
export const REMINDER_EMAIL_WORDS = {
  subject: (kind: 'session' | 'event', today: boolean) => `Your ${kind} at The Paddock is ${dayOf(today)}`,
  title: (today: boolean) => `See you ${dayOf(today)}`,
  intro: (name: string, kind: 'session' | 'event', today: boolean) => `Hi ${name}, this is a reminder of your ${kind} at the Paddock ${dayOf(today)}.`,
  guestIntro: (guest: string, bookedBy: string, kind: 'session' | 'event', today: boolean) => `Hi ${guest}, this is a reminder of the ${kind} ${bookedBy} booked you into at the Paddock ${dayOf(today)}.`,
  /** Their own waiver isn't signed. */
  waiver: (kind: 'session' | 'event') => `You haven’t signed your waiver yet. Everyone needs to sign one before ${kind === 'session' ? 'their session' : 'the event'}. It only takes a minute.`,
  /** The booker's own is signed and some of their guests' aren't. */
  guestsWaivers: (count: number) => `${count === 1 ? '1 of your guests hasn’t' : `${count} of your guests haven’t`} signed their waiver yet. You can send them their link again from your booking.`,
  signWaiver: WAIVER_EMAIL_WORDS.invite.button,
  viewBooking: 'View your booking',
  stopBefore: 'Don’t want these reminders? ',
  /** Nothing after the link: in the plain-text version its address ends the line, so no full stop is taken into it. */
  stopLink: 'Don’t send me reminders',
} as const

export interface ReminderEmailProps {
  site: string
  kind: 'session' | 'event'
  /** "See you tomorrow", or "See you today"; a waiver reminder's own. */
  title: string
  /** The intro, made by the composer (the booker's or a guest's). */
  intro: string
  /** The session's or event's name, then its lines: when (with its length), and how many are coming. */
  what: string
  lines: string[]
  /** Over the waiver line: a waiver reminder's "Before you come:". Null on any other. */
  waiverLabel: string | null
  /** A waiver line and the button under it, or the button alone. */
  waiverLine: string | null
  button: { label: string; href: string } | null
  /** A guest's own "Don't send me reminders" page; null on the booker's (their Preferences tick is how they stop them). */
  stopUrl: string | null
}

export function ReminderEmail(props: ReminderEmailProps) {
  const words = REMINDER_EMAIL_WORDS
  // As the waiver invite's: the intro under the title, the session 32 under it, the waiver line 32 under that, the
  // button 32 under the last text, then Before you arrive 32 under the button (its own 8 below it counts).
  const afterButton = props.button ? 32 - 8 - TRIM.label12.top : between('copy14', 'label12')
  return (
    <EmailFrame site={props.site} preview={props.intro}>
      <Title>{props.title}</Title>
      <Block top={between('h1', 'copy14')}>
        <Text style={TEXT.copy14}>{props.intro}</Text>
      </Block>
      <Block top={between('copy14', 'label12')}>
        <SectionTitle>{props.kind === 'session' ? WAIVER_EMAIL_WORDS.yourSession : WAIVER_EMAIL_WORDS.yourEvent}</SectionTitle>
        <NamedLines name={props.what} lines={props.lines} />
      </Block>
      {props.waiverLine && props.waiverLabel ? (
        <Block top={between('copy14', 'label12')}>
          <SectionTitle>{props.waiverLabel}</SectionTitle>
          <Lines lines={[props.waiverLine]} top={between('label12', 'copy14', 16)} />
        </Block>
      ) : props.waiverLine ? (
        <Block top={between('copy14', 'copy14')}>
          <Text style={TEXT.copy14}>{props.waiverLine}</Text>
        </Block>
      ) : null}
      {props.button ? (
        <Block top={32 - TRIM.copy14.bottom}>
          <EmailButton href={props.button.href}>{props.button.label}</EmailButton>
        </Block>
      ) : null}
      <BeforeYouArrive points={[...(props.kind === 'session' ? WAIVER_EMAIL_WORDS.sessionPoints : WAIVER_EMAIL_WORDS.eventPoints)]} top={afterButton} />
      <FindUs site={props.site} top={between('copy14', 'label12')} />
      {props.stopUrl ? (
        <>
          <HelpLineAbove />
          <Block top={between('copy12', 'copy12', 16)} bottom={32 - TRIM.copy12.bottom}>
            <Text style={TEXT.copy12}>
              {words.stopBefore}
              <Link href={props.stopUrl} style={{ ...TEXT.copy12, textDecoration: 'underline' }}>
                {words.stopLink}
              </Link>
            </Text>
          </Block>
        </>
      ) : (
        <HelpLine top={between('copy12', 'copy12')} />
      )}
    </EmailFrame>
  )
}

/** The help line with no space under it: on a guest's, the stop line follows it, 16 below. */
function HelpLineAbove() {
  return (
    <Block top={between('copy12', 'copy12')}>
      <Text style={TEXT.copy12}>{SHARED_WORDS.help}</Text>
    </Block>
  )
}
