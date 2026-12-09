import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { useState, type ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account, type AccountState } from '@/components/frame/useAccount'
import { HEALTH_AND_SAFETY_BULLETS, HEALTH_AND_SAFETY_CLOSING, HEALTH_AND_SAFETY_HEADINGS, HEALTH_AND_SAFETY_INTRO } from '@/components/info/sample-info'
import { painted } from '@/components/ui/story-kit'
import type { WaiverViewOutput } from '@/contracts/order-view'
import type { CalendarFacts } from '@/lib/calendar/ics'
import type { SignAsk, WaiverRead, WaiverSigned } from '@/lib/confirmation/api'
import { WAIVER_LINK_KEY } from '@/lib/confirmation/link'
import { WAIVER_COPY as COPY } from '@/lib/confirmation/words'
import { listenForSignIn, type SignInRequest } from '@/lib/frame/sign-in'
import type { CardPicture } from '@/lib/shop/cards'

import {
  EVENT_ONLY_SIGN_VIEW,
  EVENT_ONLY_SIGNED_VIEW,
  EVENT_SIGN_VIEW,
  EVENT_SIGNED_VIEW,
  INVALID_VIEW,
  SAMPLE_EVENT_PICTURE,
  SAMPLE_EVENT_TERMS,
  SAMPLE_EXTRA_WAIVER,
  SAMPLE_WAIVER_TEXT,
  SAMPLE_WAIVER_TEXT_UPDATED,
  SIGN_VIEW,
  SIGNED_VIEW,
  withAccount,
} from './sample-waiver'
import { WaiverPage, type WaiverText } from './WaiverPage'

// W90c: a guest's waiver page as Figma's three Stage 1 frames draw it (02 Designs - Stage 1: "Guest waiver — Sign"
// 989:5376 / 1031:10759, "Signed" 989:5803 / 1177:19553, "Link no longer valid" 989:6191 / 1031:11942), desktop and
// phone, in Dark, and the states Figma doesn't draw (the W90c report lists them). The Worker's two waiver routes, the
// server's read of an event's waiver and the calendar file are each story's own stand-ins, which note what they were
// asked: the link goes to the two routes' stand-ins and nowhere else.

/**
 * A link as the email gives it: whose place, the place's id, and its token, which has dots of its own (`v1.<the second
 * it ends>.<a signature of 43 characters>`; server/http/link-token.ts). W90d1: made up, but in that shape: while the
 * links here had three parts between dots, no story showed that the page took no real one.
 */
const LINK = `guest.2f6c1e0a-7b3d-4c5e-9f10-a1b2c3d4e5f6.v1.1893456000.${'made-up_for-stories-'.padEnd(43, '0')}`

const JIM_SIGNED_IN: AccountState = { status: 'signed_in', me: { firstName: 'Jim', email: 'jim@gmail.com', sections: ['dashboard'] } }
const SIGNED_IN: Account = { state: JIM_SIGNED_IN, check: fn(async () => JIM_SIGNED_IN), logOut: fn(async () => {}) }

const read = (view: WaiverViewOutput): WaiverRead => ({ kind: 'answer', view })
const READ_FAULT: WaiverRead = { kind: 'fault' }

type Frame = {
  /** The waiver's words as the server handed them over; null: none could be read. */
  safety?: WaiverText | null
  /** What the server hands over when the page asks it again (`router.refresh()`). */
  safetyAfterRefresh?: WaiverText
  eventTerms?: ReactNode
  /** The Worker's read, one answer for each ask, the last again once they run out. `held`: no answer at all. */
  reads: readonly (WaiverRead | 'held')[]
  /** The Worker's Sign, the same way. */
  signs?: readonly (WaiverSigned | 'held')[]
  /** The link the page was opened with; left out, the page reads the address itself. */
  link?: string | null
  /** An event's extra waiver, as the server action answers it. */
  extraWaiver?: string | null
  /** W90d3 (WQ180): the event's picture, as the server action answers it (null: none); `fails`: the ask itself fails. */
  picture?: CardPicture | null | 'fails'
  /** W90d4 (WQ183): a session's picture (its session type's), as its server action answers it (null: none). */
  sessionPicture?: CardPicture | null
  signedIn?: boolean
  summaryOpen?: boolean
}

/**
 * What the story's stand-ins were asked, for its play function. `pictures`: the Sanity ids an event's picture was asked
 * by; `sessionPictures` (W90d4): the session types' ids a session's was asked by.
 */
type Asked = { reads: string[]; signs: SignAsk[]; events: string[]; pictures: string[]; sessionPictures: string[]; calendars: CalendarFacts[] }
let asked: Asked | null = null
const noted = (): Asked => {
  if (!asked) throw new Error('This story has drawn no waiver page yet')
  return asked
}
/** Stands in for the server reading Sanity again: the page is given `safetyAfterRefresh`. */
let serverReadsAgain: () => void = () => {}

/** An ask that is never answered (the Worker taking its time). */
const never = <Answer,>(): Promise<Answer> => new Promise<Answer>(() => {})

function Page({ safety = SAMPLE_WAIVER_TEXT, safetyAfterRefresh, eventTerms = null, reads, signs = [], link, extraWaiver = null, picture = null, sessionPicture = null, signedIn = false, summaryOpen = false }: Frame) {
  const [text, setText] = useState(safety)
  const [seams] = useState(() => {
    const made: Asked = { reads: [], signs: [], events: [], pictures: [], sessionPictures: [], calendars: [] }
    asked = made
    serverReadsAgain = () => {
      if (safetyAfterRefresh) setText(safetyAfterRefresh)
    }
    const next = <Answer,>(answers: readonly (Answer | 'held')[], index: number): Promise<Answer> => {
      const answer = answers[Math.min(index, answers.length - 1)]
      if (answer === undefined || answer === 'held') return never<Answer>()
      return Promise.resolve(answer)
    }
    return {
      ask: async (given: string) => {
        made.reads.push(given)
        return next(reads, made.reads.length - 1)
      },
      sign: async (given: SignAsk) => {
        made.signs.push(given)
        return next(signs, made.signs.length - 1)
      },
      readEventWaiver: async (id: string) => {
        made.events.push(id)
        return { extraWaiver }
      },
      readEventPicture: async (id: string) => {
        made.pictures.push(id)
        if (picture === 'fails') throw new Error('The picture could not be asked for')
        return { picture }
      },
      readSessionPicture: async (id: string) => {
        made.sessionPictures.push(id)
        return { picture: sessionPicture }
      },
      saveCalendar: (facts: CalendarFacts) => {
        made.calendars.push(facts)
        return true
      },
    }
  })
  const page = (
    <main className="flex min-h-dvh flex-col">
      <WaiverPage safety={text} eventTerms={eventTerms} summaryOpen={summaryOpen} {...seams} {...(link === undefined ? {} : { link: () => link })} />
    </main>
  )
  return signedIn ? <AccountContext value={SIGNED_IN}>{page}</AccountContext> : page
}

const meta = {
  title: 'Waiver/Waiver page',
  component: Page,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true, navigation: { pathname: '/waiver' } } },
  globals: { theme: 'dark' },
  args: { link: LINK },
} satisfies Meta<typeof Page>

export default meta
type Story = StoryObj<typeof meta>

const DESKTOP = { viewport: { value: 'desktop', isRotated: false }, theme: 'dark' }
const PHONE = { viewport: { value: 'mobile', isRotated: false }, theme: 'dark' }

const box = (element: Element) => element.getBoundingClientRect()
const near = (value: number) => Math.round(value)

/** W90d5 (brief item 5): at least half a pixel of the page between the ring and each letter's box (0.94px with the press's 2px either side; -1.06px, touching, without). */
const RING_CLEARS_BY = 0.5

/**
 * W90d5 (brief item 5; W90d4 noticed 3): how far the keyboard's focus ring round the line's press stands clear of the
 * letters either side, in px: [before it, after it]. The ring reaches its outline's offset and width out from the
 * press's box; each letter is the box a text range gives it (its advance, so its ink is inside). The line is its
 * words, the press, then its words (`line.firstChild` and `line.lastChild` the two runs of text).
 */
function ringClearance(line: HTMLElement, press: HTMLElement): [number, number] {
  const style = getComputedStyle(press)
  const reach = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth)
  const letter = (node: ChildNode | null, which: 'last' | 'first'): DOMRect => {
    const text = node?.textContent ?? ''
    const at = which === 'last' ? text.trimEnd().length - 1 : text.length - text.trimStart().length
    const range = document.createRange()
    range.setStart(node as Node, at)
    range.setEnd(node as Node, at + 1)
    return range.getBoundingClientRect()
  }
  const ring = box(press)
  return [ring.left - reach - letter(line.firstChild, 'last').right, letter(line.lastChild, 'first').left - (ring.right + reach)]
}

/** The page's own fonts are in before anything is measured (a line of capitals differs by a pixel in the stand-in font). */
const fontsIn = async () => {
  await document.fonts.ready
}

/** The left edge and width of the grid's columns 3 to 13 and 15 to 22 at 1440px (Figma draws them 133 / 633 and 841 / 458: the checkout's own columns). */
const MAIN = [134, 641]
const RIGHT = [842, 464]

// --- Sign.

/** "Guest waiver — Sign" (989:5376): the intro, the waiver's words as Sanity holds them, the tick and Sign waiver; the booking in the right column. */
export const SignDesktop: Story = {
  name: 'Sign, desktop (989:5376)',
  args: { reads: [read(SIGN_VIEW)] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const title = await canvas.findByRole('heading', { level: 1, name: 'Hi Jim, Bob Test has booked you in.' })
    await fontsIn()
    const eyebrow = canvas.getByText('Waiver Consent')
    const note = canvas.getByText('Please sign the waiver before your visit. It only takes a couple of minutes.')
    // 80px under the header's 73, then 24px between the intro's three lines.
    await expect(near(box(eyebrow).top)).toBe(153)
    await expect([near(box(title).top - box(eyebrow).bottom), near(box(note).top - box(title).bottom)]).toEqual([24, 24])
    const main = title.parentElement?.parentElement as HTMLElement
    await expect([near(box(main).left), near(box(main).width)]).toEqual(MAIN)
    // W90c2 (WQ156): the waiver's words are the Health & Safety page's own parts (Figma 1303:43617), 64px under the
    // intro: the sub-heading in Copy 16, "Last updated" 16px under it in Copy 14 and muted, the intro 32px on, the eight
    // sections 32px on, every one shut and 8px apart, and the closing line 32px under the last.
    const text = canvasElement.querySelector('[data-waiver-text]') as HTMLElement
    await expect(text).toHaveAccessibleName('Health & Safety')
    await expect(near(box(text).top - box(note).bottom)).toBe(64)
    const name = within(text).getByRole('heading', { level: 2, name: 'Sauna & Cold Plunge Disclaimer' })
    const updated = within(text).getByText('Last updated: 20 October 2026')
    const intro = within(text).getByText(HEALTH_AND_SAFETY_INTRO).closest('p') as HTMLElement
    await expect([near(box(name).top - box(text).top), near(box(updated).top - box(name).bottom), near(box(intro).top - box(updated).bottom)]).toEqual([0, 16, 32])
    await expect([getComputedStyle(name).fontSize, getComputedStyle(updated).fontSize, getComputedStyle(updated).color]).toEqual(['16px', '14px', painted(text, 'text-text-muted-primary', 'color')])
    const cards = [...text.querySelectorAll<HTMLElement>('[data-accordion]')]
    await expect(cards.map((card) => card.querySelector('button')?.textContent)).toEqual(HEALTH_AND_SAFETY_HEADINGS.map((heading, index) => `${index + 1}. ${heading}`))
    // Each section is a heading of the page (under the waiver's own), its button saying it is shut.
    await expect(within(text).getAllByRole('heading', { level: 3 })).toHaveLength(8)
    await expect(cards.map((card) => card.querySelector('button')?.getAttribute('aria-expanded'))).toEqual(Array(8).fill('false'))
    await expect([near(box(cards[0]!).top - box(intro).bottom), near(box(cards[0]!).width)]).toEqual([32, 641])
    await expect(cards.map((card) => near(box(card).height))).toEqual(Array(8).fill(41))
    await expect(cards.slice(1).map((card, index) => near(box(card).top - box(cards[index]!).bottom))).toEqual(Array(7).fill(8))
    const closing = within(text).getByText(HEALTH_AND_SAFETY_CLOSING).closest('p') as HTMLElement
    await expect([near(box(closing).top - box(cards[7]!).bottom), near(box(text).bottom - box(closing).bottom)]).toEqual([32, 0])
    // A shut section's words are in the page, and not shown.
    await expect(within(cards[0]!).getByText(HEALTH_AND_SAFETY_BULLETS[0]!)).not.toBeVisible()
    // The tick (unticked, on its card) 64px under the words, and Sign waiver 32px under it, the column's whole width.
    const tick = canvas.getByRole('checkbox', { name: 'I confirm I have read and accept The Paddock waiver and Safety Terms.' })
    await expect(tick).not.toBeChecked()
    const tickCard = tick.closest('[data-checkbox]') as HTMLElement
    await expect(near(box(tickCard).top - box(text).bottom)).toBe(64)
    const sign = canvas.getByRole('button', { name: 'Sign waiver' })
    await expect([near(box(sign).top - box(tickCard).bottom), near(box(sign).width)]).toEqual([32, 641])
    // The right column: "Your booking" over its card, level with the intro.
    const heading = canvas.getByRole('heading', { level: 2, name: 'Your booking' })
    await expect([near(box(heading).top), near(box(heading).left)]).toEqual([153, RIGHT[0]])
    const card = canvasElement.querySelector('[data-waiver-card]') as HTMLElement
    await expect([near(box(card).left), near(box(card).width), near(box(card).top - box(heading).bottom)]).toEqual([...RIGHT, 16])
    const booking = within(card)
    await expect(booking.getByText('Contrast Therapy')).toBeVisible()
    await expect(booking.getByText('08:00 - Thursday 12 November')).toBeVisible()
    await expect(booking.getByText('60 min - Public - Booked by Bob Test')).toBeVisible()
    // The club's address opens the map in a new tab, telling it nothing (no opener, no referrer; the address alone),
    // and says so in its name (W93a, WQ232: hidden words, heard by a screen reader).
    const map = booking.getByRole('link', { name: 'The Paddock, Old Town, Hebden Bridge, HX7 8SW (opens in a new tab)' })
    await expect([map.getAttribute('target'), map.getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer'])
    await expect(map.getAttribute('href')).toBe('https://www.google.com/maps/search/?api=1&query=The%20Paddock%2C%20Old%20Town%2C%20Hebden%20Bridge%2C%20HX7%208SW')
    // Add to calendar hands over this booking's file.
    await userEvent.click(booking.getByRole('button', { name: 'Add to calendar' }))
    await expect(noted().calendars).toEqual([SIGN_VIEW.booking?.calendar])
    // The page was read with the link, once, and nothing was signed.
    await expect(noted().reads).toEqual([LINK])
    await expect(noted().signs).toEqual([])
    // W90d3 (WQ180): a session's box is plain, as the frame draws it, while its session type has no picture. W90d4
    // (WQ183): its picture is asked for by the session type's Sanity id alone; an event's never is.
    const pictureBox = card.querySelector('[data-waiver-picture]') as HTMLElement
    await expect([near(box(pictureBox).width), near(box(pictureBox).height), pictureBox.querySelector('img')]).toEqual([48, 60, null])
    await expect(noted().pictures).toEqual([])
    await waitFor(() => expect(noted().sessionPictures).toEqual(['service-contrast-therapy']))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** "Guest waiver — Sign", phone (1031:10759): the booking is the bar straight under the header, closed; a press opens it. */
export const SignPhone: Story = {
  name: 'Sign, phone (1031:10759)',
  args: { reads: [read(SIGN_VIEW)] },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    const title = await canvas.findByRole('heading', { level: 1, name: 'Hi Jim, Bob Test has booked you in.' })
    await fontsIn()
    const bar = canvasElement.querySelector('[data-waiver-summary]') as HTMLElement
    // Under the header's 57px, the window's whole width, 24px above and below its words.
    await expect([near(box(bar).top), near(box(bar).left), near(box(bar).width)]).toEqual([57, 0, 390])
    const toggle = within(bar).getByRole('button', { name: 'Your booking' })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(near(box(toggle).top - box(bar).top)).toBe(24)
    // The intro 32px under the bar, 16px in.
    const eyebrow = canvas.getByText('Waiver Consent')
    await expect([near(box(eyebrow).top - box(bar).bottom), near(box(eyebrow).left)]).toEqual([32, 16])
    await expect(near(box(title).width)).toBe(358)
    // No right column on a phone, and nothing wider than the window.
    await expect(canvasElement.querySelector('[data-waiver-card]')).toBeNull()
    await expect(document.documentElement.scrollWidth).toBe(390)
    // Pressed, it opens in place: the booking, its address and Add to calendar.
    await userEvent.click(toggle)
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(within(bar).getByText('08:00 - Thursday 12 November')).toBeVisible()
    await expect(within(bar).getByText('60 min - Public - Booked by Bob Test')).toBeVisible()
    await userEvent.click(within(bar).getByRole('button', { name: 'Add to calendar' }))
    await expect(noted().calendars).toHaveLength(1)
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/**
 * W90c2: the waiver's sections open and shut by the keyboard, each saying which it is (`aria-expanded`); any number may
 * be open at once, and the tick and Sign waiver stay where the Tab key finds them, after the last section.
 */
export const SectionsByKeyboard: Story = {
  name: 'The sections open and shut by the keyboard',
  args: { reads: [read(SIGN_VIEW)] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hi Jim, Bob Test has booked you in.' })
    const text = canvasElement.querySelector('[data-waiver-text]') as HTMLElement
    const first = within(text).getByRole('button', { name: '1. Health & Medical Conditions' })
    const second = within(text).getByRole('button', { name: '2. Understanding & Accepting the Risks' })
    first.focus()
    await userEvent.keyboard('{Enter}')
    await expect(first).toHaveAttribute('aria-expanded', 'true')
    const held = document.getElementById(first.getAttribute('aria-controls') as string) as HTMLElement
    await expect(held).toHaveAccessibleName('1. Health & Medical Conditions')
    await waitFor(() => expect(within(held).getByText(HEALTH_AND_SAFETY_BULLETS[0]!)).toBeVisible())
    await expect(within(held).getAllByRole('listitem')).toHaveLength(6)
    // Tab goes on to the next section's heading: nothing inside the open one takes it (its words are plain text).
    await userEvent.tab()
    await expect(second).toHaveFocus()
    await userEvent.keyboard(' ')
    await expect([first.getAttribute('aria-expanded'), second.getAttribute('aria-expanded')]).toEqual(['true', 'true'])
    // Shut again by the keyboard: hidden once it has finished shutting (WQ80).
    await userEvent.keyboard('{Enter}')
    await expect(second).toHaveAttribute('aria-expanded', 'false')
    first.focus()
    await userEvent.keyboard(' ')
    await expect(first).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => expect(held).not.toBeVisible())
    // Opening a section sends nothing and ticks nothing.
    await expect(noted().signs).toEqual([])
    await expect(canvas.getByRole('checkbox', { name: COPY.confirm })).not.toBeChecked()
  },
}

/** Not drawn: Sign waiver pressed with the box unticked. Nothing is sent, and the box says what it needs (Figma's Checkbox, Error=yes). */
export const SignWithoutTheTick: Story = {
  name: 'Sign pressed without the tick: nothing is sent',
  args: { reads: [read(SIGN_VIEW)], signs: [{ kind: 'answer', view: SIGNED_VIEW }] },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Sign waiver' }))
    const tick = canvas.getByRole('checkbox', { name: COPY.confirm })
    await expect(await canvas.findByText(COPY.tickFirst)).toBeVisible()
    await expect(tick).toHaveAttribute('aria-invalid', 'true')
    await expect(noted().signs).toEqual([])
    // Ticked, the words go.
    await userEvent.click(tick)
    await expect(canvas.queryByText(COPY.tickFirst)).toBeNull()
  },
}

/**
 * Sign: the link, the tick and the version of the words this page drew go to the Worker, once; while it works the
 * button shows the ring and a second press sends nothing; signed, the page is "Signed" and focus is on its heading.
 */
export const SignSigns: Story = {
  name: 'Sign: the version the page drew is sent, once; then the page is Signed',
  args: { reads: [read(SIGN_VIEW)], signs: [{ kind: 'answer', view: SIGNED_VIEW }] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('checkbox', { name: COPY.confirm }))
    const sign = canvas.getByRole('button', { name: 'Sign waiver' })
    await userEvent.click(sign)
    await userEvent.click(sign)
    const title = await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await expect(noted().signs).toEqual([{ link: LINK, version: SAMPLE_WAIVER_TEXT.version, eventVersion: null }])
    await waitFor(() => expect(title).toHaveFocus())
    await expect(canvas.queryByRole('button', { name: 'Sign waiver' })).toBeNull()
    // The read was not asked again: Sign answers the page itself.
    await expect(noted().reads).toEqual([LINK])
    // W90d3 (WQ179): Jim has no account (Sign's answer says so too), so he is offered one.
    await expect(within(canvasElement.querySelector('[data-save-your-details]') as HTMLElement).getByRole('button', { name: 'Create an account' })).toBeVisible()
  },
}

/** WQ109: while Sign is on its way the button is busy (the ring in its label's place) and can't be pressed again. */
export const SignWorking: Story = {
  name: 'Sign working: the ring, and no second press',
  args: { reads: [read(SIGN_VIEW)], signs: ['held'] },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('checkbox', { name: COPY.confirm }))
    const sign = canvas.getByRole('button', { name: 'Sign waiver' })
    await userEvent.click(sign)
    await waitFor(() => expect(sign).toHaveAttribute('aria-busy', 'true'))
    await expect(canvas.getByText(COPY.signing)).toBeInTheDocument()
    await userEvent.click(sign)
    await expect(noted().signs).toHaveLength(1)
  },
}

const CHANGED = 'The waiver has just been updated. Please read it again before signing.'

/**
 * W89f: the waiver was published again after this page drew it. The Worker signs nothing and says so; the page shows
 * its words, has the server read the text again, asks the Worker for the page again and unticks the box. Ticked and
 * pressed again, the new version is what is sent.
 */
export const WaiverChanged: Story = {
  name: 'The waiver changed since the page drew it: its words, the text read again, the box unticked',
  args: {
    reads: [read(SIGN_VIEW)],
    signs: [{ kind: 'refused', reason: 'waiver_changed', message: CHANGED }, { kind: 'answer', view: SIGNED_VIEW }],
    safetyAfterRefresh: SAMPLE_WAIVER_TEXT_UPDATED,
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const refresh = getRouter().refresh
    refresh.mockImplementation(() => serverReadsAgain())
    const tick = await canvas.findByRole('checkbox', { name: COPY.confirm })
    await userEvent.click(tick)
    await userEvent.click(canvas.getByRole('button', { name: 'Sign waiver' }))
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(CHANGED))
    await expect(refresh).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(noted().reads).toEqual([LINK, LINK]))
    await expect(tick).not.toBeChecked()
    // The words as they are now.
    await expect(await canvas.findByText('Children under 18 may not use the sauna or the plunge.')).toBeVisible()
    await expect(canvas.getByRole('heading', { level: 1, name: 'Hi Jim, Bob Test has booked you in.' })).toBeVisible()
    await userEvent.click(tick)
    await userEvent.click(canvas.getByRole('button', { name: 'Sign waiver' }))
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await expect(noted().signs.map((sent) => sent.version)).toEqual([SAMPLE_WAIVER_TEXT.version, SAMPLE_WAIVER_TEXT_UPDATED.version])
  },
}

const UNAVAILABLE = "We couldn't load the waiver just now, so it hasn't been signed. Please try again in a moment."

/** The Worker couldn't read the waiver's version just now: its words, nothing signed, and Sign stays as it was. */
export const WaiverUnavailable: Story = {
  name: 'The waiver can’t be read just now: the Worker’s words, and Sign stays',
  args: { reads: [read(SIGN_VIEW)], signs: [{ kind: 'refused', reason: 'waiver_unavailable', message: UNAVAILABLE }] },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const tick = await canvas.findByRole('checkbox', { name: COPY.confirm })
    await userEvent.click(tick)
    await userEvent.click(canvas.getByRole('button', { name: 'Sign waiver' }))
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(UNAVAILABLE))
    await expect(tick).toBeChecked()
    await expect(canvas.getByRole('button', { name: 'Sign waiver' })).not.toHaveAttribute('aria-busy', 'true')
    await expect(getRouter().refresh).not.toHaveBeenCalled()
    await expect(noted().reads).toHaveLength(1)
  },
}

/** Sign had no answer: the page's own words, which don't say whether it was signed; pressed again, it is. */
export const SignNoAnswer: Story = {
  name: 'Sign has no answer: the page’s words; pressed again, signed',
  args: { reads: [read(SIGN_VIEW)], signs: [{ kind: 'fault' }, { kind: 'answer', view: SIGNED_VIEW }] },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('checkbox', { name: COPY.confirm }))
    await userEvent.click(canvas.getByRole('button', { name: 'Sign waiver' }))
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(COPY.signFault))
    await expect(canvas.getByRole('heading', { level: 1, name: 'Hi Jim, Bob Test has booked you in.' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Sign waiver' }))
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await expect(noted().signs).toHaveLength(2)
  },
}

// --- Signed.

/** "Guest waiver — Signed" (989:5803): the intro, Before you arrive, Find us, Save your details and Visit The Paddock; the booking beside them. */
export const SignedDesktop: Story = {
  name: 'Signed, desktop (989:5803)',
  args: { reads: [read(SIGNED_VIEW)] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const title = await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await fontsIn()
    await expect(near(box(canvas.getByText('Waiver signed')).top)).toBe(153)
    const note = canvas.getByText('We’ve emailed a copy of your signed waiver to jim@gmail.com. See you on Thursday 12 November.')
    await expect(near(box(note).top - box(title).bottom)).toBe(24)
    // Before you arrive: the session's two points; Find us 32px under them.
    const before = canvas.getByRole('heading', { level: 2, name: 'Before you arrive:' })
    await expect(near(box(before).top - box(note).bottom)).toBe(64)
    await expect(canvas.getByText('Arrive 10 minutes before your session to check in.')).toBeVisible()
    await expect(canvas.getByText('Bring swimwear and a water bottle. Towels and robes can be hired.')).toBeVisible()
    await expect(canvas.queryByText(/Your guests need to sign/)).toBeNull()
    await expect(canvas.getByRole('heading', { level: 2, name: 'Find us at:' })).toBeVisible()
    // Save your details: its sentence, and Create an account, which opens sign-in with Jim's email (WQ132).
    const card = canvasElement.querySelector('[data-save-your-details]') as HTMLElement
    await expect([near(box(card).left), near(box(card).width)]).toEqual(MAIN)
    await expect(within(card).getByText('Create an account with jim@gmail.com to book and manage your own visits.')).toBeVisible()
    let opened: SignInRequest | null = null
    const stop = listenForSignIn((request) => {
      opened = request
    })
    try {
      await userEvent.click(within(card).getByRole('button', { name: 'Create an account' }))
      await expect(opened).toEqual({ email: 'jim@gmail.com' })
    } finally {
      stop()
    }
    // Visit The Paddock: the small secondary button, hugging its words, to the home page.
    const visit = canvas.getByRole('link', { name: 'Visit The Paddock' })
    await expect([visit.getAttribute('href'), near(box(visit).left), near(box(visit).top - box(card).bottom)]).toEqual(['/', MAIN[0], 64])
    await expect(box(visit).width).toBeLessThan(220)
    // The booking is still beside it, with Add to calendar. Nothing to sign.
    const booking = within(canvasElement.querySelector('[data-waiver-card]') as HTMLElement)
    await expect(booking.getByText('08:00 - Thursday 12 November')).toBeVisible()
    await expect(booking.getByRole('button', { name: 'Add to calendar' })).toBeVisible()
    await expect(canvas.queryByRole('checkbox')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Sign waiver' })).toBeNull()
  },
}

/** "Guest waiver — Signed", phone (1177:19553): the bar under the header, then the same blocks in one column. */
export const SignedPhone: Story = {
  name: 'Signed, phone (1177:19553)',
  args: { reads: [read(SIGNED_VIEW)] },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await fontsIn()
    const bar = canvasElement.querySelector('[data-waiver-summary]') as HTMLElement
    await expect([near(box(bar).top), near(box(bar).width)]).toEqual([57, 390])
    await expect(near(box(canvas.getByText('Waiver signed')).top - box(bar).bottom)).toBe(32)
    const card = canvasElement.querySelector('[data-save-your-details]') as HTMLElement
    await expect([near(box(card).left), near(box(card).width)]).toEqual([16, 358])
    // Create an account fills its card; Visit The Paddock hugs its words.
    await expect(near(box(within(card).getByRole('button', { name: 'Create an account' })).width)).toBe(326)
    await expect(box(canvas.getByRole('link', { name: 'Visit The Paddock' })).width).toBeLessThan(220)
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/** Not drawn: someone is signed in on this browser, so there is no account to make: no Save your details card. */
export const SignedWhileSignedIn: Story = {
  name: 'Signed, with someone signed in: no Save your details',
  args: { reads: [read(SIGNED_VIEW)], signedIn: true },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await expect(canvasElement.querySelector('[data-save-your-details]')).toBeNull()
    await expect(canvas.getByRole('link', { name: 'Visit The Paddock' })).toBeVisible()
  },
}

/** Not drawn: a guest whose place holds no email (staff added them): no copy was emailed, and there is no account to offer. */
export const SignedWithNoEmail: Story = {
  name: 'Signed, a guest with no email: no emailed copy, no Save your details',
  args: { reads: [read({ ...SIGNED_VIEW, guest: { firstName: 'Jim', name: 'Jim Test', email: null, hasAccount: false } })] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await expect(canvas.getByText('See you on Thursday 12 November.')).toBeVisible()
    await expect(canvas.queryByText(/emailed a copy/)).toBeNull()
    await expect(canvasElement.querySelector('[data-save-your-details]')).toBeNull()
  },
}

/**
 * W90d3 (WQ179), not drawn: the guest's email already has an account (the Worker's read says so: `guest.hasAccount`),
 * so there is none to make. No Save your details card; Visit The Paddock follows Find us at the column's own 64px, as
 * it does for someone signed in. Everything else of the signed page is as drawn.
 */
export const SignedWithAnAccount: Story = {
  name: 'Signed, the guest’s email already has an account: no Save your details (WQ179)',
  args: { reads: [read(withAccount(SIGNED_VIEW))] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await fontsIn()
    await expect(canvasElement.querySelector('[data-save-your-details]')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Create an account' })).toBeNull()
    await expect(canvas.queryByText(/Create an account with/)).toBeNull()
    // The emailed copy is still said, and the booking is still beside it.
    await expect(canvas.getByText('We’ve emailed a copy of your signed waiver to jim@gmail.com. See you on Thursday 12 November.')).toBeVisible()
    await expect(within(canvasElement.querySelector('[data-waiver-card]') as HTMLElement).getByRole('button', { name: 'Add to calendar' })).toBeVisible()
    const findUs = canvas.getByRole('heading', { level: 2, name: 'Find us at:' }).closest('section') as HTMLElement
    const visit = canvas.getByRole('link', { name: 'Visit The Paddock' })
    await expect([visit.getAttribute('href'), near(box(visit).left), near(box(visit).top - box(findUs).bottom)]).toEqual(['/', MAIN[0], 64])
  },
}

/** The same on a phone: the one column without the card, and nothing wider than the window. */
export const SignedWithAnAccountPhone: Story = {
  name: 'Signed, the guest’s email already has an account, phone',
  args: { reads: [read(withAccount(SIGNED_VIEW))] },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await expect(canvasElement.querySelector('[data-save-your-details]')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Create an account' })).toBeNull()
    await expect(canvas.getByRole('link', { name: 'Visit The Paddock' })).toBeVisible()
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/**
 * W90d3 (WQ179): Sign's own answer is the page as it now is, the guest's account with it. Signed from this page, a
 * guest whose email has an account is offered none ("Sign: … then the page is Signed" holds the guest who has none).
 */
export const SignedFromThePageWithAnAccount: Story = {
  name: 'Sign, for a guest whose email has an account: Signed, with no Save your details',
  args: { reads: [read(withAccount(SIGN_VIEW))], signs: [{ kind: 'answer', view: withAccount(SIGNED_VIEW) }] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('checkbox', { name: COPY.confirm }))
    await userEvent.click(canvas.getByRole('button', { name: 'Sign waiver' }))
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await expect(canvasElement.querySelector('[data-save-your-details]')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Create an account' })).toBeNull()
    await expect(canvas.getByRole('link', { name: 'Visit The Paddock' })).toBeVisible()
  },
}

// --- Link no longer valid.

/** "Guest waiver — Link no longer valid" (989:6191): the one message, Visit The Paddock, and Need help? in the right column. Nothing of any booking. */
export const NoLongerValidDesktop: Story = {
  name: 'Link no longer valid, desktop (989:6191)',
  args: { reads: [read(INVALID_VIEW)] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const title = await canvas.findByRole('heading', { level: 1, name: 'This link is no longer valid.' })
    await fontsIn()
    await expect(near(box(canvas.getByText('Waiver')).top)).toBe(153)
    const note = canvas.getByText('This booking has already taken place or has been cancelled, so the waiver can’t be signed. If you’ve been booked in again, look out for a new email.')
    await expect(near(box(note).top - box(title).bottom)).toBe(24)
    const visit = canvas.getByRole('link', { name: 'Visit The Paddock' })
    await expect([visit.getAttribute('href'), near(box(visit).top - box(note).bottom)]).toEqual(['/', 64])
    const help = canvasElement.querySelector('[data-waiver-help]') as HTMLElement
    await expect([near(box(help).left), near(box(help).width), near(box(help).top)]).toEqual([...RIGHT, 153])
    await expect(within(help).getByRole('heading', { level: 2, name: 'Need help?' })).toBeVisible()
    await expect(help.textContent).toContain('Contact us at info@thepaddockwellnessclub.co.uk and we’ll sort it out.')
    const mail = within(help).getByRole('link', { name: 'info@thepaddockwellnessclub.co.uk' })
    await expect([mail.getAttribute('href'), getComputedStyle(mail).textDecorationLine]).toEqual(['mailto:info@thepaddockwellnessclub.co.uk', 'underline'])
    // No booking, nothing to sign, nothing to add to a calendar.
    await expect(canvasElement.querySelector('[data-waiver-booking]')).toBeNull()
    await expect(canvas.queryByRole('button')).toBeNull()
  },
}

/** "Guest waiver — Link no longer valid", phone (1031:11942): no bar; 80px under the header; the help card last, under the button. */
export const NoLongerValidPhone: Story = {
  name: 'Link no longer valid, phone (1031:11942)',
  args: { reads: [read(INVALID_VIEW)] },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'This link is no longer valid.' })
    await fontsIn()
    await expect(canvasElement.querySelector('[data-waiver-summary]')).toBeNull()
    await expect(near(box(canvas.getByText('Waiver')).top)).toBe(137)
    const visit = canvas.getByRole('link', { name: 'Visit The Paddock' })
    const help = canvasElement.querySelector('[data-waiver-help]') as HTMLElement
    await expect([near(box(help).top - box(visit).bottom), near(box(help).left), near(box(help).width)]).toEqual([64, 16, 358])
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/** Opened with no link at all (a mail scanner can drop what follows `#`): as any link that fits nothing, and the Worker is asked nothing. */
export const NoLinkAtAll: Story = {
  name: 'Opened with no link: no longer valid, and nothing is asked',
  args: { reads: [read(SIGN_VIEW)], link: null },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 1, name: 'This link is no longer valid.' })
    await expect(noted().reads).toEqual([])
  },
}

// --- An event with a waiver of its own (not drawn in Figma).

/**
 * Not drawn: a guest's place at an event that has a waiver of its own, which is signed with the club's. Its words
 * (Events settings' terms, then the event's extra waiver) are under the club's, asked of the server by the event's
 * Sanity id alone; the tick names both; Sign sends the event's version as the read gave it.
 */
export const EventWithItsOwnWaiver: Story = {
  name: 'An event with a waiver of its own: its words, one tick for both, its version sent',
  args: { reads: [read(EVENT_SIGN_VIEW)], signs: [{ kind: 'answer', view: EVENT_SIGNED_VIEW }], eventTerms: SAMPLE_EVENT_TERMS, extraWaiver: SAMPLE_EXTRA_WAIVER },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hi Jim, Bob Test has booked you in.' })
    // The server was asked for the event's words by its Sanity id, never the link.
    await expect(noted().events).toEqual(['event-aufguss'])
    const event = canvasElement.querySelector('[data-waiver-event]') as HTMLElement
    await expect(canvas.getByRole('button', { name: 'Event Waiver' })).toHaveAttribute('aria-expanded', 'true')
    await expect(within(event).getByText(/^Events run in all weathers/)).toBeVisible()
    await expect(within(event).getByText(/^Aufguss is hot/)).toBeVisible()
    await expect(within(event).getByText('Do not take part if you are pregnant or have a heart condition.')).toBeVisible()
    // The booking: an event has no length or kind to show.
    const booking = within(canvasElement.querySelector('[data-waiver-card]') as HTMLElement)
    await expect(booking.getByText('16:00 - Sunday 27 December')).toBeVisible()
    await expect(booking.getByText('Booked by Bob Test')).toBeVisible()
    await userEvent.click(canvas.getByRole('checkbox', { name: COPY.confirmWithEvent }))
    await userEvent.click(canvas.getByRole('button', { name: 'Sign waiver' }))
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await expect(noted().signs).toEqual([{ link: LINK, version: SAMPLE_WAIVER_TEXT.version, eventVersion: '3f9a1c0b7d2e' }])
    // Signed: an event's Before you arrive.
    await expect(canvas.getByText('Arrive 10 minutes before your event starts to check in.')).toBeVisible()
    await expect(canvas.getByText(/See you on Sunday 27 December\./)).toBeVisible()
  },
}

/** Not drawn: the event's own waiver can't be read, so it can't be shown, so nothing can be signed: the page's fault words and Try again. */
export const EventWaiverCannotBeRead: Story = {
  name: 'An event’s own waiver can’t be read: nothing to sign, Try again',
  args: { reads: [read(EVENT_SIGN_VIEW)], extraWaiver: null },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(COPY.fault)).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Sign waiver' })).toBeNull()
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible()
  },
}

// --- The booking's picture (W90d3, WQ180).

/**
 * W90d3 (WQ180). The waiver's own frames draw a session, whose box is plain; an event's picture is drawn in the same
 * 48 by 60 box as Figma's SummaryItem draws an event's (956:15638, "Aufguss Session with Henry"): filling the box, cut
 * to its 4px corners. The site's server is asked for it once, by the event's Sanity id alone: never with the link.
 */
export const EventPictureDesktop: Story = {
  name: 'An event’s picture in the booking card (WQ180)',
  args: { reads: [read(EVENT_SIGNED_VIEW)], picture: SAMPLE_EVENT_PICTURE },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await expect(SAMPLE_EVENT_PICTURE).not.toBeNull()
    const card = canvasElement.querySelector('[data-waiver-card]') as HTMLElement
    await waitFor(() => expect(card.querySelector('[data-waiver-picture] img')).not.toBeNull())
    const pictureBox = card.querySelector('[data-waiver-picture]') as HTMLElement
    const image = pictureBox.querySelector('img') as HTMLImageElement
    // The event's first gallery picture as a card draws it, at the box's own width; it says nothing the title beside it doesn't.
    await expect([image.getAttribute('src'), image.getAttribute('srcset'), image.getAttribute('sizes'), image.getAttribute('alt')]).toEqual([SAMPLE_EVENT_PICTURE?.src, SAMPLE_EVENT_PICTURE?.srcSet, '48px', ''])
    // The box as drawn: 48 by 60, 16px inside the card, the words 16px from it. The picture fills it, cut to its 4px corners.
    await expect([near(box(pictureBox).width), near(box(pictureBox).height), near(box(pictureBox).left - box(card).left), near(box(pictureBox).top - box(card).top)]).toEqual([48, 60, 16, 16])
    await expect([near(box(image).width), near(box(image).height), near(box(image).left - box(pictureBox).left), near(box(image).top - box(pictureBox).top)]).toEqual([48, 60, 0, 0])
    await expect([getComputedStyle(image).objectFit, getComputedStyle(pictureBox).borderRadius, getComputedStyle(pictureBox).overflow]).toEqual(['cover', '4px', 'clip'])
    await expect(near(box(within(card).getByText('Aufguss Session with Henry')).left - box(pictureBox).right)).toBe(16)
    // Asked by the event's Sanity id alone, once. The link went to the Worker's read and nowhere else.
    await expect(noted().pictures).toEqual(['event-aufguss'])
    await expect(noted().reads).toEqual([LINK])
  },
}

/** The same in the phone's bar, opened: the picture in its box at the bar's left edge, 16px in. */
export const EventPicturePhone: Story = {
  name: 'An event’s picture in the phone’s bar, opened',
  args: { reads: [read(EVENT_SIGNED_VIEW)], picture: SAMPLE_EVENT_PICTURE, summaryOpen: true },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    const bar = canvasElement.querySelector('[data-waiver-summary]') as HTMLElement
    await waitFor(() => expect(bar.querySelector('[data-waiver-picture] img')).not.toBeNull())
    const pictureBox = bar.querySelector('[data-waiver-picture]') as HTMLElement
    const image = pictureBox.querySelector('img') as HTMLImageElement
    await expect([near(box(pictureBox).width), near(box(pictureBox).height), near(box(pictureBox).left)]).toEqual([48, 60, 16])
    await expect([near(box(image).width), near(box(image).height), image.getAttribute('alt'), getComputedStyle(image).objectFit]).toEqual([48, 60, '', 'cover'])
    await expect(noted().pictures).toEqual(['event-aufguss'])
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/** To sign, too: the picture is the booking's, whatever the page's state. */
export const EventPictureToSign: Story = {
  name: 'An event’s picture on the page to sign',
  args: { reads: [read(EVENT_SIGN_VIEW)], eventTerms: SAMPLE_EVENT_TERMS, extraWaiver: SAMPLE_EXTRA_WAIVER, picture: SAMPLE_EVENT_PICTURE },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hi Jim, Bob Test has booked you in.' })
    const card = canvasElement.querySelector('[data-waiver-card]') as HTMLElement
    await waitFor(() => expect(card.querySelector('[data-waiver-picture] img')).not.toBeNull())
    // Its waiver and its picture were each asked for by the event's Sanity id, once.
    await expect([noted().events, noted().pictures]).toEqual([['event-aufguss'], ['event-aufguss']])
  },
}

/**
 * A second link opened in the same tab (only what follows `#` changes): the page is read again, and the first booking's
 * picture is not kept for the second's. Here an event's place, then a session's: the box is plain again, and the
 * server was asked for a picture once, for the event.
 */
export const PictureIsItsOwnBookings: Story = {
  name: 'Another link in the same tab: the first booking’s picture is not shown for the second',
  args: { reads: [read(EVENT_SIGNED_VIEW), read(SIGNED_VIEW)], picture: SAMPLE_EVENT_PICTURE },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    const card = canvasElement.querySelector('[data-waiver-card]') as HTMLElement
    await waitFor(() => expect(card.querySelector('[data-waiver-picture] img')).not.toBeNull())
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await waitFor(() => expect(within(canvasElement.querySelector('[data-waiver-card]') as HTMLElement).getByText('Contrast Therapy')).toBeVisible())
    await expect(canvasElement.querySelector('[data-waiver-card] [data-waiver-picture] img')).toBeNull()
    await expect(noted().reads).toEqual([LINK, LINK])
    await expect(noted().pictures).toEqual(['event-aufguss'])
  },
}

/** An event with no picture in Sanity: the plain box on Object/Product BG, as a session's. */
export const EventWithNoPicture: Story = {
  name: 'An event with no picture: the plain box',
  args: { reads: [read(EVENT_SIGNED_VIEW)], picture: null },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await waitFor(() => expect(noted().pictures).toEqual(['event-aufguss']))
    const pictureBox = canvasElement.querySelector('[data-waiver-card] [data-waiver-picture]') as HTMLElement
    const fill = painted(pictureBox, 'bg-object-product-bg')
    await expect([near(box(pictureBox).width), near(box(pictureBox).height), pictureBox.querySelector('img'), getComputedStyle(pictureBox).backgroundColor]).toEqual([48, 60, null, fill])
  },
}

/** The picture can't be asked for (the server's read fails): the plain box, and the page stands as it is. */
export const EventPictureCannotBeRead: Story = {
  name: 'An event’s picture can’t be asked for: the plain box, and the page stands',
  args: { reads: [read(EVENT_SIGNED_VIEW)], picture: 'fails' },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    await waitFor(() => expect(noted().pictures).toEqual(['event-aufguss']))
    await expect(canvasElement.querySelector('[data-waiver-card] [data-waiver-picture] img')).toBeNull()
    await expect(within(canvasElement.querySelector('[data-waiver-card]') as HTMLElement).getByText('Aufguss Session with Henry')).toBeVisible()
    await expect(canvas.queryByText(COPY.fault)).toBeNull()
  },
}

/**
 * W90d4 (WQ183): a session's picture, its session type's first Sanity image, in the same box as an event's (Figma's
 * Image, 48 by 60, which its frames draw plain for a session: in Sanity there was none). Asked for by the session
 * type's Sanity id alone, once; never as an event's.
 */
export const SessionPictureDesktop: Story = {
  name: 'A session’s picture in the booking card (WQ183)',
  args: { reads: [read(SIGNED_VIEW)], sessionPicture: SAMPLE_EVENT_PICTURE },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    const card = canvasElement.querySelector('[data-waiver-card]') as HTMLElement
    await waitFor(() => expect(card.querySelector('[data-waiver-picture] img')).not.toBeNull())
    const pictureBox = card.querySelector('[data-waiver-picture]') as HTMLElement
    const image = pictureBox.querySelector('img') as HTMLImageElement
    await expect([near(box(pictureBox).width), near(box(pictureBox).height), near(box(image).width), near(box(image).height)]).toEqual([48, 60, 48, 60])
    await expect(getComputedStyle(image).objectFit).toBe('cover')
    await expect([noted().sessionPictures, noted().pictures]).toEqual([['service-contrast-therapy'], []])
  },
}

/** The same session in the phone's bar, opened: the picture in its box at the bar's left edge, 16px in. */
export const SessionPicturePhone: Story = {
  name: 'A session’s picture in the phone’s bar, opened',
  args: { reads: [read(SIGNED_VIEW)], sessionPicture: SAMPLE_EVENT_PICTURE, summaryOpen: true },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Thanks Jim, you’re all set.' })
    const bar = canvasElement.querySelector('[data-waiver-summary]') as HTMLElement
    await waitFor(() => expect(bar.querySelector('[data-waiver-picture] img')).not.toBeNull())
    const pictureBox = bar.querySelector('[data-waiver-picture]') as HTMLElement
    await expect([near(box(pictureBox).width), near(box(pictureBox).height), near(box(pictureBox).left)]).toEqual([48, 60, 16])
    await expect(noted().sessionPictures).toEqual(['service-contrast-therapy'])
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/** Not drawn: the read had no answer. The page's fault words and Try again, which asks again (the waiver's words too). */
export const ReadHasNoAnswer: Story = {
  name: 'The page can’t be read: its fault words, and Try again',
  args: { reads: [READ_FAULT, read(SIGN_VIEW)] },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(COPY.fault)).toBeVisible()
    await expect(canvas.queryByRole('checkbox')).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }))
    await canvas.findByRole('heading', { level: 1, name: 'Hi Jim, Bob Test has booked you in.' })
    await expect(noted().reads).toEqual([LINK, LINK])
    await expect(getRouter().refresh).toHaveBeenCalledTimes(1)
  },
}

/** The same on a phone: clear of the header that lies over the top of the page. */
export const ReadHasNoAnswerPhone: Story = {
  name: 'The page can’t be read, phone',
  args: { reads: [READ_FAULT] },
  globals: PHONE,
  play: async ({ canvas }) => {
    const words = await canvas.findByText(COPY.fault)
    await expect(box(words).top).toBeGreaterThanOrEqual(57)
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible()
  },
}

/**
 * Not drawn: Sanity has no Health & Safety page to show, it couldn't be read, or (W90c2, WQ157) it has no Last updated
 * date, which is the version a signature records: the server hands the page no words (app/waiver/page.tsx), and with
 * nothing to agree to there is nothing to tick or sign. The page's fault words, and Try again, which has the server
 * read the page again (a date set since is then there).
 */
export const NoWaiverWords: Story = {
  name: 'No words, or no Last updated date: nothing to sign',
  args: { reads: [read(SIGN_VIEW)], safety: null, safetyAfterRefresh: SAMPLE_WAIVER_TEXT },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const refresh = getRouter().refresh
    refresh.mockImplementation(() => serverReadsAgain())
    await expect(await canvas.findByText(COPY.fault)).toBeVisible()
    await expect(canvas.getByRole('alert')).toHaveTextContent('We couldn’t load your waiver just now. Please try again.')
    await expect(canvas.queryByRole('button', { name: 'Sign waiver' })).toBeNull()
    await expect(canvas.queryByRole('checkbox')).toBeNull()
    await expect(noted().signs).toEqual([])
    // Try again: the words are read again, and with a date on the page it can be signed.
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }))
    await expect(refresh).toHaveBeenCalledTimes(1)
    await expect(await canvas.findByRole('button', { name: 'Sign waiver' })).toBeVisible()
    await expect(canvas.getByText('Last updated: 20 October 2026')).toBeVisible()
  },
}

/** Not drawn: while the page is read there is the Dark page alone, and a screen reader is told. */
export const Loading: Story = {
  args: { reads: ['held'] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await waitFor(() => expect(noted().reads).toEqual([LINK]))
    await expect(canvas.getByText(COPY.loading)).toBeInTheDocument()
    await expect(canvasElement.querySelector('[data-waiver="loading"]')).not.toBeNull()
    await expect(canvas.queryByRole('heading')).toBeNull()
  },
}

// --- The link (brief item 4).

/** What follows `#` in this story's own address, put there before the page is drawn: a link in the Worker's own shape (W90d1). */
const ADDRESS_SIGNATURE = 'made-up_in-the-address-'.padEnd(43, '0')
const ADDRESS_LINK = `attendee.9d41c7aa-2e5f-4b6a-8c7d-0f1e2d3c4b5a.v1.1893456000.${ADDRESS_SIGNATURE}`

/**
 * The page reads its link from what follows `#` in the address (lib/confirmation/link.ts), takes it off the address at
 * once and keeps it in the tab for a reload; it goes to the Worker's read in a body and nowhere else. Here the story's
 * own address is given the link before the page is drawn.
 */
export const TheLinkLeavesTheAddress: Story = {
  name: 'The link is read from after #, taken off the address and kept in the tab',
  args: { reads: [read(SIGN_VIEW)] },
  globals: DESKTOP,
  beforeEach: () => {
    const kept = window.sessionStorage.getItem(WAIVER_LINK_KEY)
    window.sessionStorage.removeItem(WAIVER_LINK_KEY)
    window.history.replaceState(window.history.state, '', `#${ADDRESS_LINK}`)
    return () => {
      if (window.location.hash !== '') window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`)
      if (kept === null) window.sessionStorage.removeItem(WAIVER_LINK_KEY)
      else window.sessionStorage.setItem(WAIVER_LINK_KEY, kept)
    }
  },
  render: (args) => <Page reads={args.reads} />,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hi Jim, Bob Test has booked you in.' })
    // The Worker's read was given the link whole.
    await expect(noted().reads).toEqual([ADDRESS_LINK])
    // It is off the address (so it is in no copied address, no bookmark, and nothing a later request could name).
    await expect(window.location.hash).toBe('')
    await expect(window.location.href).not.toContain(ADDRESS_SIGNATURE)
    // Kept in the tab, for a reload.
    await expect(window.sessionStorage.getItem(WAIVER_LINK_KEY)).toBe(ADDRESS_LINK)
    // Nothing the browser has asked for since the page was drawn names it.
    const named = performance.getEntriesByType('resource').filter((entry) => entry.name.includes(ADDRESS_SIGNATURE))
    await expect(named).toEqual([])
  },
}

// --- W90d4 (the waiver page helper's block). WQ178: an event that asks only its own waiver. WQ184: the Log in line.

/**
 * W90d4 (WQ178), not drawn: an event whose Sauna & Cold Plunge Disclaimer switch is off, with a waiver of its own. The
 * Worker's read holds no Health & Safety waiver, so the page to sign is the Sign frame's own parts with the event's
 * waiver alone: none of the club's words, the tick naming the event's waiver only, and Sign telling the Worker that no
 * Health & Safety version was shown (`version: null`), with the event's own as the read gave it.
 */
export const EventAsksOnlyItsOwnWaiver: Story = {
  name: 'An event that asks only its own waiver (WQ178): its words alone, its own tick, no Health & Safety version sent',
  args: { reads: [read(EVENT_ONLY_SIGN_VIEW)], signs: [{ kind: 'answer', view: EVENT_ONLY_SIGNED_VIEW }], eventTerms: SAMPLE_EVENT_TERMS, extraWaiver: SAMPLE_EXTRA_WAIVER },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hi Jim, Bob Test has booked you in.' })
    await fontsIn()
    const note = canvas.getByText(COPY.pleaseSign)
    const text = canvasElement.querySelector('[data-waiver-text]') as HTMLElement
    // The waiver on this page is the event's: none of the club's words are here.
    await expect(text).toHaveAccessibleName('Event Waiver')
    await expect(within(text).queryByRole('heading', { name: 'Sauna & Cold Plunge Disclaimer' })).toBeNull()
    await expect(canvas.queryByText(/Last updated/)).toBeNull()
    await expect(canvas.queryByText(HEALTH_AND_SAFETY_INTRO)).toBeNull()
    const cards = [...text.querySelectorAll<HTMLElement>('[data-accordion]')]
    await expect(cards.map((card) => card.querySelector('button')?.textContent)).toEqual(['Event Waiver'])
    await expect(canvas.getByRole('button', { name: 'Event Waiver' })).toHaveAttribute('aria-expanded', 'true')
    // Events settings' terms, then the event's own words: asked of the server by the event's Sanity id alone.
    const event = canvasElement.querySelector('[data-waiver-event]') as HTMLElement
    await expect(within(event).getByText(/^Events run in all weathers/)).toBeVisible()
    await expect(within(event).getByText(/^Aufguss is hot/)).toBeVisible()
    await expect(within(event).getByText('Do not take part if you are pregnant or have a heart condition.')).toBeVisible()
    await expect(noted().events).toEqual(['event-aufguss'])
    // The Sign frame's own places: the words 64px under the intro, the tick 64px under them, Sign waiver 32px under it.
    await expect(near(box(text).top - box(note).bottom)).toBe(64)
    const tick = canvas.getByRole('checkbox', { name: 'I confirm I have read and accept the Event Waiver.' })
    await expect(tick).not.toBeChecked()
    await expect(canvas.queryByRole('checkbox', { name: COPY.confirm })).toBeNull()
    await expect(canvas.queryByRole('checkbox', { name: COPY.confirmWithEvent })).toBeNull()
    const tickCard = tick.closest('[data-checkbox]') as HTMLElement
    await expect(near(box(tickCard).top - box(text).bottom)).toBe(64)
    const sign = canvas.getByRole('button', { name: 'Sign waiver' })
    await expect([near(box(sign).top - box(tickCard).bottom), near(box(sign).width)]).toEqual([32, 641])
    // Unticked, nothing is sent.
    await userEvent.click(sign)
    await expect(await canvas.findByText(COPY.tickFirst)).toBeVisible()
    await expect(noted().signs).toEqual([])
    await userEvent.click(tick)
    await userEvent.click(sign)
    await canvas.findByRole('heading', { level: 1, name: COPY.allSet('Jim') })
    // Sign told the Worker what this page showed: no Health & Safety version, and the event's own as the read gave it.
    await expect(noted().signs).toEqual([{ link: LINK, version: null, eventVersion: '3f9a1c0b7d2e' }])
    // Signed: an event's Before you arrive, as any event's.
    await expect(canvas.getByText('Arrive 10 minutes before your event starts to check in.')).toBeVisible()
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** The same on a phone: the bar under the header, the event's waiver and its own tick, and nothing wider than the window. */
export const EventAsksOnlyItsOwnWaiverPhone: Story = {
  name: 'An event that asks only its own waiver, phone',
  args: { reads: [read(EVENT_ONLY_SIGN_VIEW)], eventTerms: SAMPLE_EVENT_TERMS, extraWaiver: SAMPLE_EXTRA_WAIVER },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hi Jim, Bob Test has booked you in.' })
    await fontsIn()
    const bar = canvasElement.querySelector('[data-waiver-summary]') as HTMLElement
    await expect([near(box(bar).top), near(box(bar).width)]).toEqual([57, 390])
    const text = canvasElement.querySelector('[data-waiver-text]') as HTMLElement
    await expect([near(box(text).left), near(box(text).width)]).toEqual([16, 358])
    await expect(within(text).queryByRole('heading', { name: 'Sauna & Cold Plunge Disclaimer' })).toBeNull()
    await expect(within(text).getByText(/^Aufguss is hot/)).toBeVisible()
    await expect(canvas.getByRole('checkbox', { name: COPY.confirmEventOnly })).not.toBeChecked()
    await expect(near(box(canvas.getByRole('button', { name: 'Sign waiver' })).width)).toBe(358)
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/**
 * W90d4 (WQ178): the "no Health & Safety words, nothing to sign" fault is for a place that is asked for that waiver.
 * An event that asks only its own is signed whether or not Sanity's Health & Safety page can be read just now.
 */
export const EventOnlyNeedsNoHealthAndSafetyWords: Story = {
  name: 'An event that asks only its own waiver is signed though the Health & Safety page can’t be read',
  args: { reads: [read(EVENT_ONLY_SIGN_VIEW)], signs: [{ kind: 'answer', view: EVENT_ONLY_SIGNED_VIEW }], safety: null, eventTerms: SAMPLE_EVENT_TERMS, extraWaiver: SAMPLE_EXTRA_WAIVER },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hi Jim, Bob Test has booked you in.' })
    await expect(canvas.queryByText(COPY.fault)).toBeNull()
    await userEvent.click(canvas.getByRole('checkbox', { name: COPY.confirmEventOnly }))
    await userEvent.click(canvas.getByRole('button', { name: 'Sign waiver' }))
    await canvas.findByRole('heading', { level: 1, name: COPY.allSet('Jim') })
    await expect(noted().signs).toEqual([{ link: LINK, version: null, eventVersion: '3f9a1c0b7d2e' }])
  },
}

/** The other way, as before: an event that asks both, with no Health & Safety words to show, has nothing to sign. */
export const EventWithBothAndNoWords: Story = {
  name: 'An event that asks both, with no Health & Safety words: nothing to sign, as before',
  args: { reads: [read(EVENT_SIGN_VIEW)], safety: null, eventTerms: SAMPLE_EVENT_TERMS, extraWaiver: SAMPLE_EXTRA_WAIVER },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(COPY.fault)).toBeVisible()
    await expect(canvas.queryByRole('checkbox')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Sign waiver' })).toBeNull()
    await expect(noted().signs).toEqual([])
  },
}

/**
 * A read "to sign" that asks for nothing (the Worker never answers one: a place asked for neither waiver has no page)
 * is not a page with an empty waiver and a tick: with nothing to show there is nothing to agree to, so it is the
 * page's fault words, and no Sign can be sent.
 */
export const SignThatAsksForNothing: Story = {
  name: 'A read to sign that asks for no waiver: nothing to sign',
  args: { reads: [read({ ...EVENT_ONLY_SIGN_VIEW, waivers: { healthAndSafety: null, event: null } })] },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(COPY.fault)).toBeVisible()
    await expect(canvas.queryByRole('checkbox')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Sign waiver' })).toBeNull()
    await expect(noted().signs).toEqual([])
  },
}

/**
 * W90d4 (WQ178): the event's switch is turned back on while the page is open. The Worker signs nothing and says the
 * waiver has changed (what the page showed is no longer what the place is asked); the page reads again and is then
 * the page for both: the club's words above the event's, and the tick for both, unticked. Signed, the Health & Safety
 * version goes with the event's.
 */
export const EventOnlyThenAsksBoth: Story = {
  name: 'The event asks for the disclaimer again while the page is open: the Worker’s words, then the page for both',
  args: {
    reads: [read(EVENT_ONLY_SIGN_VIEW), read(EVENT_SIGN_VIEW)],
    signs: [{ kind: 'refused', reason: 'waiver_changed', message: CHANGED }, { kind: 'answer', view: EVENT_SIGNED_VIEW }],
    eventTerms: SAMPLE_EVENT_TERMS,
    extraWaiver: SAMPLE_EXTRA_WAIVER,
  },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('checkbox', { name: COPY.confirmEventOnly }))
    await userEvent.click(canvas.getByRole('button', { name: 'Sign waiver' }))
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(CHANGED))
    await waitFor(() => expect(noted().reads).toEqual([LINK, LINK]))
    const both = await canvas.findByRole('checkbox', { name: COPY.confirmWithEvent })
    await expect(both).not.toBeChecked()
    const text = canvasElement.querySelector('[data-waiver-text]') as HTMLElement
    await expect(text).toHaveAccessibleName('Health & Safety')
    await expect(within(text).getByRole('heading', { level: 2, name: 'Sauna & Cold Plunge Disclaimer' })).toBeVisible()
    await expect(within(text).getByText(/^Aufguss is hot/)).toBeVisible()
    await userEvent.click(both)
    await userEvent.click(canvas.getByRole('button', { name: 'Sign waiver' }))
    await canvas.findByRole('heading', { level: 1, name: COPY.allSet('Jim') })
    await expect(noted().signs.map((sent) => [sent.version, sent.eventVersion])).toEqual([
      [null, '3f9a1c0b7d2e'],
      [SAMPLE_WAIVER_TEXT.version, '3f9a1c0b7d2e'],
    ])
  },
}

/** A read of the same place once signed: the signed page as any event's, with nothing left to sign. */
export const EventOnlySigned: Story = {
  name: 'An event that asks only its own waiver, signed',
  args: { reads: [read(EVENT_ONLY_SIGNED_VIEW)] },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 1, name: COPY.allSet('Jim') })
    await expect(canvas.getByText(`${COPY.emailedCopy('jim@gmail.com')} ${COPY.seeYouOn('Sunday 27 December')}`)).toBeVisible()
    await expect(canvas.queryByRole('checkbox')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Sign waiver' })).toBeNull()
    // Nothing is read for a page with nothing to sign: the event's words are asked for only to sign them.
    await expect(noted().events).toEqual([])
  },
}

/**
 * W90d4 (WQ184), not drawn: the signed page of a guest whose email already has an account. Under the thanks, in the
 * note's own style, "Have an account? Log in to see your bookings.": Log in is a press inside the words (underlined,
 * as TextLink is drawn) that opens the sign-in popup with their email filled in, by a pointer or the keyboard. They
 * are offered no Save your details (WQ179): one or the other.
 */
export const SignedLogInLine: Story = {
  name: 'Signed, the guest’s email already has an account: "Have an account? Log in to see your bookings." (WQ184)',
  args: { reads: [read(withAccount(SIGNED_VIEW))] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: COPY.allSet('Jim') })
    await fontsIn()
    const note = canvas.getByText(`${COPY.emailedCopy('jim@gmail.com')} ${COPY.seeYouOn('Thursday 12 November')}`)
    const line = canvasElement.querySelector('[data-waiver-log-in]') as HTMLElement
    await expect(line.textContent).toBe('Have an account? Log in to see your bookings.')
    // Under the thanks, in the intro's own rhythm: 24px under the note, at the column's left edge, in the note's own style.
    await expect([near(box(line).top - box(note).bottom), near(box(line).left)]).toEqual([24, MAIN[0]])
    await expect([getComputedStyle(line).fontSize, getComputedStyle(line).color]).toEqual([getComputedStyle(note).fontSize, getComputedStyle(note).color])
    const logIn = within(line).getByRole('button', { name: 'Log in' })
    await expect([getComputedStyle(logIn).textDecorationLine, getComputedStyle(logIn).fontSize]).toEqual(['underline', getComputedStyle(note).fontSize])
    // The rest keeps its places: Before you arrive 64px under the intro's last line.
    const before = canvas.getByRole('heading', { level: 2, name: 'Before you arrive:' })
    await expect(near(box(before).top - box(line).bottom)).toBe(64)
    // Pressed, it opens sign-in with Jim's email filled in (WQ132): by a pointer, and by the keyboard.
    const opened: SignInRequest[] = []
    const stop = listenForSignIn((request) => {
      opened.push(request)
    })
    try {
      await userEvent.click(logIn)
      logIn.focus()
      await userEvent.keyboard('{Enter}')
      await expect(opened).toEqual([{ email: 'jim@gmail.com' }, { email: 'jim@gmail.com' }])
    } finally {
      stop()
    }
    // W90d5 (brief item 5): focused from the keyboard, the site's ring (2px, 2px out) is drawn round Log in, and it
    // clears the words either side, "account?" and "to", by at least a pixel each (in W90d4 it touched both).
    await expect([getComputedStyle(logIn).outlineStyle, getComputedStyle(logIn).outlineWidth, getComputedStyle(logIn).outlineOffset]).toEqual(['solid', '2px', '2px'])
    const clear = ringClearance(line, logIn)
    await expect(Math.min(...clear), `the ring is ${clear[0].toFixed(2)}px from "account?" and ${clear[1].toFixed(2)}px from "to"`).toBeGreaterThanOrEqual(RING_CLEARS_BY)
    // One or the other: no Save your details beside it. The link was sent nowhere new.
    await expect(canvasElement.querySelector('[data-save-your-details]')).toBeNull()
    await expect(noted().reads).toEqual([LINK])
  },
}

/** The same on a phone: the line in the one column, and nothing wider than the window. */
export const SignedLogInLinePhone: Story = {
  name: 'Signed, the guest’s email already has an account, phone: the Log in line',
  args: { reads: [read(withAccount(SIGNED_VIEW))] },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: COPY.allSet('Jim') })
    await fontsIn()
    const line = canvasElement.querySelector('[data-waiver-log-in]') as HTMLElement
    await expect(line.textContent).toBe('Have an account? Log in to see your bookings.')
    await expect(near(box(line).left)).toBe(16)
    await expect(box(line).right).toBeLessThanOrEqual(374)
    await expect(within(line).getByRole('button', { name: 'Log in' })).toBeVisible()
    await expect(document.documentElement.scrollWidth).toBe(390)
    // W90d5 (brief item 5): focused from the keyboard, the ring round Log in clears the words either side here too.
    const logIn = within(line).getByRole('button', { name: 'Log in' })
    logIn.focus()
    await userEvent.keyboard('{ArrowRight}')
    await expect(getComputedStyle(logIn).outlineStyle).toBe('solid')
    const clear = ringClearance(line, logIn)
    await expect(Math.min(...clear), `the ring is ${clear[0].toFixed(2)}px from "account?" and ${clear[1].toFixed(2)}px from "to"`).toBeGreaterThanOrEqual(RING_CLEARS_BY)
  },
}

/** The other way: a guest whose email has no account is offered Save your details, and no Log in line. */
export const SignedNoLogInLineWithoutAnAccount: Story = {
  name: 'Signed, a guest with no account: Save your details, and no Log in line',
  args: { reads: [read(SIGNED_VIEW)] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: COPY.allSet('Jim') })
    await expect(canvasElement.querySelector('[data-waiver-log-in]')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Log in' })).toBeNull()
    await expect(within(canvasElement.querySelector('[data-save-your-details]') as HTMLElement).getByRole('button', { name: 'Create an account' })).toBeVisible()
  },
}

/** Someone is signed in on this browser already: there is nobody to log in, whatever the guest's email has. */
export const SignedNoLogInLineWhenSignedIn: Story = {
  name: 'Signed, with someone signed in: no Log in line',
  args: { reads: [read(withAccount(SIGNED_VIEW))], signedIn: true },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: COPY.allSet('Jim') })
    await expect(canvasElement.querySelector('[data-waiver-log-in]')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Log in' })).toBeNull()
    await expect(canvasElement.querySelector('[data-save-your-details]')).toBeNull()
  },
}

/** A place that holds no email has none to fill in: no Log in line (and no emailed copy is spoken of). */
export const SignedNoLogInLineWithNoEmail: Story = {
  name: 'Signed, a guest with no email: no Log in line',
  args: { reads: [read({ ...SIGNED_VIEW, guest: { firstName: 'Jim', name: 'Jim Test', email: null, hasAccount: true } })] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: COPY.allSet('Jim') })
    await expect(canvasElement.querySelector('[data-waiver-log-in]')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Log in' })).toBeNull()
    await expect(canvas.queryByText(/emailed a copy/)).toBeNull()
  },
}

/** Sign's own answer is the page as it now is: signed from this page, a guest whose email has an account is shown the line at once. */
export const SignedFromThePageOffersLogIn: Story = {
  name: 'Sign, for a guest whose email has an account: Signed, with the Log in line',
  args: { reads: [read(withAccount(SIGN_VIEW))], signs: [{ kind: 'answer', view: withAccount(SIGNED_VIEW) }] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('checkbox', { name: COPY.confirm }))
    // To sign there is no such line: it belongs to the thanks.
    await expect(canvasElement.querySelector('[data-waiver-log-in]')).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: 'Sign waiver' }))
    await canvas.findByRole('heading', { level: 1, name: COPY.allSet('Jim') })
    await expect((canvasElement.querySelector('[data-waiver-log-in]') as HTMLElement).textContent).toBe('Have an account? Log in to see your bookings.')
    await expect(canvasElement.querySelector('[data-save-your-details]')).toBeNull()
  },
}
