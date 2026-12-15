// Brief W89f item 4 (WQ137, WQ135; W89a plan 6.3, 6.4): a guest's two waiver emails, from Figma 05 Emails.
// - "Guest waiver invite" (desktop 1218:343, mobile 1218:352): who booked them, the session or event, SIGN WAIVER (the
//   guest's own link, /waiver#<link>: after `#` since W90b2), Before you arrive, Find us. An event with its own waiver
//   says so: the page asks for both. W90d4 (WQ178): an event that asks only its own waiver (its disclaimer switch is
//   off) says that alone (`disclaimer: false`, `inviteBody`).
// - "Signed waiver copy" (desktop 1218:361, mobile 1218:370): the session, "You can view the waiver you signed here."
//   with "here" a link to the waiver page in its signed state (WQ135: no attachment of the waiver), ADD TO CALENDAR (the
//   same page, which has Add to calendar; the .ics is attached too), Before you arrive, Find us. W92z2 (N-emails 3):
//   its plain-text line ends with the link (the full stop after "here" is shown, and not written after the address).
// The template is given its words; when the session is ("08:00 - Thursday 12 November - 60 min") is written by the
// composer with the site's one formatter (WQ69, which has no year: Figma's frames show one).
// W94a (WQ257; Wayne, 11 Dec 2026): the session's (or event's) name in the booking card's Label 12, not Figma's Copy 14.
import { Link, Text } from 'react-email'
import { BeforeYouArrive, between, Block, EmailButton, EmailFrame, FindUs, HelpLine, Lines, NamedLines, SectionTitle, TEXT, Title, TRIM } from './parts'

/** Figma's words, and the lead's drafts where Figma has none (WQ139). */
export const WAIVER_EMAIL_WORDS = {
  invite: {
    subject: 'Please sign your waiver for The Paddock',
    title: 'Sign your waiver',
    intro: (guest: string, bookedBy: string, kind: 'session' | 'event') => `Hi ${guest}, ${bookedBy} has booked you into ${kind === 'session' ? 'a session' : 'an event'} at the Paddock.`,
    body: 'Everyone needs to sign a waiver before their session. It only takes a minute.',
    /** Draft (WQ139). */
    eventBody: 'Everyone needs to sign a waiver before the event. It only takes a minute.',
    /** Draft (WQ139): an event with its own waiver. */
    eventBodyWithOwnWaiver: 'Everyone needs to sign a waiver before the event, and this event has a waiver of its own too. It only takes a minute.',
    /**
     * Draft for Wayne (W90d4, WQ178; WQ139's way): an event that asks only its own waiver (its Sauna & Cold Plunge
     * Disclaimer switch is off). It names that waiver alone: nothing here says everyone signs the club's.
     */
    eventBodyOwnWaiverOnly: 'This event has a waiver of its own, which everyone needs to sign before the event. It only takes a minute.',
    button: 'Sign waiver',
  },
  signed: {
    subject: 'Your waiver is signed',
    title: 'Your waiver is signed',
    intro: (guest: string, kind: 'session' | 'event') => `Thanks ${guest}, you’re all set for your ${kind} at the Paddock.`,
    viewBefore: 'You can view the waiver you signed ',
    viewLink: 'here',
    viewAfter: '.',
    button: 'Add to calendar',
  },
  yourSession: 'Your session:',
  /** Draft (WQ139). */
  yourEvent: 'Your event:',
  sessionPoints: ['Arrive 10 minutes before your session to check in.', 'Bring swimwear and a water bottle. Towels and robes can be hired.'],
  /** Draft (WQ139). */
  eventPoints: ['Arrive 10 minutes before your event starts to check in.', 'Bring swimwear and a water bottle. Towels and robes can be hired.'],
} as const

interface WaiverEmailBase {
  site: string
  guestFirstName: string
  kind: 'session' | 'event'
  /** The session's or event's name, then when it is. */
  what: string
  when: string
  waiverUrl: string
}

export interface GuestWaiverInviteProps extends WaiverEmailBase {
  bookedBy: string
  /** An event with a waiver of its own. */
  eventWaiver: boolean
  /**
   * W90d4 (WQ178): whether the place is asked for the club's own waiver (the Sauna & Cold Plunge Disclaimer). Missing:
   * true, as every session and every event was until the event's own switch. False: an event that asks only its own
   * waiver (the composer sends no invite at all to a place asked for neither).
   */
  disclaimer?: boolean
}

/**
 * The invite's one sentence about what is to be signed: a session's is Figma's, an event's three are drafts (WQ139).
 * W90d4 (WQ178): with `disclaimer` false the event asks only its own waiver, and the sentence names that one alone.
 */
export function inviteBody(props: Pick<GuestWaiverInviteProps, 'kind' | 'eventWaiver' | 'disclaimer'>): string {
  const words = WAIVER_EMAIL_WORDS.invite
  if (props.kind === 'session') return words.body
  if (props.disclaimer === false) return words.eventBodyOwnWaiverOnly
  return props.eventWaiver ? words.eventBodyWithOwnWaiver : words.eventBody
}

/**
 * "Your session:" and the session, or the event. W94a (WQ257): its name drawn as the order confirmation's booking card
 * draws its title (Label 12, uppercase), as every booking email draws it, where Figma's frames draw it in Copy 14: Wayne's
 * choice when asked (11 Dec 2026). The time stays Copy 14.
 */
function Session({ kind, what, when, top }: { kind: 'session' | 'event'; what: string; when: string; top: number }) {
  const lines = [when].filter((line) => line !== '')
  return (
    <Block top={top}>
      <SectionTitle>{kind === 'session' ? WAIVER_EMAIL_WORDS.yourSession : WAIVER_EMAIL_WORDS.yourEvent}</SectionTitle>
      {what ? <NamedLines name={what} lines={lines} /> : <Lines lines={lines} top={between('label12', 'copy14', 16)} />}
    </Block>
  )
}

/** The end both share: Before you arrive, Find us, the help line. The button's own 8 below it counts in the 32. */
function After({ site, kind }: { site: string; kind: 'session' | 'event' }) {
  return (
    <>
      <BeforeYouArrive points={[...(kind === 'session' ? WAIVER_EMAIL_WORDS.sessionPoints : WAIVER_EMAIL_WORDS.eventPoints)]} top={32 - 8 - TRIM.label12.top} />
      <FindUs site={site} top={between('copy14', 'label12')} />
      <HelpLine top={between('copy12', 'copy12')} />
    </>
  )
}

export function GuestWaiverInviteEmail(props: GuestWaiverInviteProps) {
  const words = WAIVER_EMAIL_WORDS.invite
  const body = inviteBody(props)
  const intro = words.intro(props.guestFirstName, props.bookedBy, props.kind)
  return (
    <EmailFrame site={props.site} preview={intro}>
      <Title>{words.title}</Title>
      <Block top={between('h1', 'copy14')}>
        <Text style={TEXT.copy14}>{intro}</Text>
      </Block>
      <Session kind={props.kind} what={props.what} when={props.when} top={between('copy14', 'label12')} />
      <Block top={between('copy14', 'copy14')}>
        <Text style={TEXT.copy14}>{body}</Text>
      </Block>
      <Block top={32 - TRIM.copy14.bottom}>
        <EmailButton href={props.waiverUrl}>{words.button}</EmailButton>
      </Block>
      <After site={props.site} kind={props.kind} />
    </EmailFrame>
  )
}

export type SignedWaiverCopyProps = WaiverEmailBase

export function SignedWaiverCopyEmail(props: SignedWaiverCopyProps) {
  const words = WAIVER_EMAIL_WORDS.signed
  const intro = words.intro(props.guestFirstName, props.kind)
  return (
    <EmailFrame site={props.site} preview={intro}>
      <Title>{words.title}</Title>
      <Block top={between('h1', 'copy14')}>
        <Text style={TEXT.copy14}>{intro}</Text>
      </Block>
      <Session kind={props.kind} what={props.what} when={props.when} top={between('copy14', 'label12')} />
      <Block top={between('copy14', 'copy14')}>
        <Text style={TEXT.copy14}>
          {words.viewBefore}
          <Link href={props.waiverUrl} style={{ ...TEXT.copy14, textDecoration: 'underline' }}>
            {words.viewLink}
          </Link>
          {/* W92z2 (the W92z audit's N-emails 3): the full stop is shown as before, and left out of the plain-text version,
              whose line then ends with the link: a mail program that makes its own link from the text could take a "."
              after the address into it, and the Worker refuses a link its signature doesn't end. */}
          <span data-skip-in-text="true">{words.viewAfter}</span>
        </Text>
      </Block>
      <Block top={32 - TRIM.copy14.bottom}>
        <EmailButton href={props.waiverUrl}>{words.button}</EmailButton>
      </Block>
      <After site={props.site} kind={props.kind} />
    </EmailFrame>
  )
}
