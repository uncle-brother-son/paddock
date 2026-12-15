import { fontOf, heardNow, ringCutOffBy, toastSaid, toastSaysNow, whenWordsArrive } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { fakeStripe } from '@/components/checkout/sample-payment'
import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerDetailsOutput } from '@/contracts/checkout'
import type { CustomerEmailCheckOutput, CustomerEmailSyncOutput } from '@/contracts/customer-account'
import type { AccountSection } from '@/contracts/sign-in'
import type { AccountAsks } from '@/lib/account/api'
import type { EmailChangeSeam } from '@/lib/account/email-change'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'
import type { EmailCodeChecked, EmailCodeSent } from '@/lib/sign-in/email-code'

import { AccountDetails } from './AccountDetails'
import { AccountShell } from './AccountShell'
import { EMAIL_INVALID, EMAIL_OFF, EMAIL_SAME, EMAIL_TAKEN, EMAIL_TAKEN_AFTER_CODE, EMAIL_TOO_MANY_TRIES, EMAIL_TRY_AGAIN, NO_WRITES } from './sample-writes'

// W92j (Q-A6 / WQ238): Change email on Personal info (components/account/EmailChangePopup.tsx), as the page draws it:
// the email pressed, the new email popup (Figma 02 Designs - Stage 1, 1180:23962, drawn on a phone only: G2), the code
// popup (1399:38299; on a phone 1180:24087), then the account's record following and "Email updated". Bob changes
// bob@gmail.com to bob.new@gmail.com (the code popup's sample). The Worker (its check and its sync) and Supabase (the
// code sent to the new address, the code confirmed) are the story's own, answering at once unless a story says. The
// login's token is 'story-login', and 'story-login-new' once the code is confirmed (Supabase gives the browser a new
// session then). A play waits for the popup's own fields, never its heading.

const BOB = 'bob@gmail.com'
const NEW = 'bob.new@gmail.com'
/** W92j2: an address another customer's record holds. */
const TAKEN = 'bob.taken@gmail.com'

const SECTIONS: AccountSection[] = ['dashboard', 'bookings', 'events', 'orders', 'store_credit', 'details', 'preferences']

/** Figma's Personal info sample. */
const DETAILS: CustomerDetailsOutput = {
  firstName: 'Bob',
  lastName: 'Test',
  email: BOB,
  phone: '07700 900123',
  dateOfBirth: '1990-01-01',
  address: { line1: '12 Market Street', line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA' },
  savedCard: { brand: 'visa', last4: '1234', expMonth: 8, expYear: 2028 },
  storeCredit: '0.00',
  emailChangeStuck: false,
}

function done<Answer>(answer: Answer): AccountWrite<Answer> {
  return { kind: 'done', answer }
}
const NO_ANSWER = { kind: 'no_answer' } as const
const SIGNED_OUT = { kind: 'signed_out' } as const

/** What a story's Worker and Supabase do. */
type Script = {
  /** The address the sign-in holds as the story starts (the record's, unless said: a change confirmed before, whose record never followed). */
  login?: string
  /** What the Worker's check answers, in order (the last again): `free` (the address as the record would hold it), unless said. */
  check?: readonly (AccountWrite<CustomerEmailCheckOutput> | 'free')[]
  /** What Supabase answers to a change asked for (Send code, Resend code), in order (the last again): `sent`, unless said. */
  send?: readonly EmailCodeSent[]
  /** What Supabase answers to the code, in order (the last again): `confirmed`, unless said. */
  confirm?: readonly EmailCodeChecked[]
  /**
   * What the Worker's sync answers, in order (the last again): `changed` (the record takes the sign-in's address),
   * unless said. `lost`: the record changed and its answer never came.
   */
  sync?: readonly (AccountWrite<CustomerEmailSyncOutput> | 'changed' | 'lost')[]
  /** Whether the Worker mends a record left behind its sign-in when the frame asks who is signed in (L-A16): it does, unless said. */
  mends?: boolean
  /**
   * W92j2 (WQ246): an address another customer's record holds. While the sign-in has it and the record doesn't, the
   * details read says the email change is stuck (`emailChangeStuck`), as the Worker's does.
   */
  taken?: string
  /** The check, the code's sending, the code's check or the sync waits until the story lets it go (`held.answer`). */
  hold?: 'check' | 'send' | 'confirm' | 'sync'
}

/** The story's Worker and Supabase as they stand: made afresh before each story (`fresh`). */
const world: { record: string; login: string; token: string } = { record: BOB, login: BOB, token: 'story-login' }

const TOKEN = async (): Promise<string> => world.token

const CHECK = fn<Account['check']>()
const DETAILS_READ = fn<AccountAsks['details']>()
const CHECK_CALL = fn<AccountWrites['emailCheck']>()
const SYNC_CALL = fn<AccountWrites['emailSync']>()
const SEND = fn<EmailChangeSeam['send']>()
const CONFIRM = fn<EmailChangeSeam['confirm']>()
const WRITES: AccountWrites = { ...NO_WRITES, emailCheck: CHECK_CALL, emailSync: SYNC_CALL }
const SEAM: EmailChangeSeam = { send: SEND, confirm: CONFIRM }

/** An answer the story gives when it is ready (to see the popup while something is on its way). */
const held: { answer: () => void } = { answer: () => {} }

/** The turn's answer from a list: each in order, the last again; none given, `otherwise`. */
const turnOf = <Said,>(said: readonly Said[], turn: number, otherwise: Said): Said => said[Math.min(turn, said.length - 1)] ?? otherwise

/** Before each story: the Worker and Supabase as the story says. */
const fresh =
  (script: Script = {}) =>
  () => {
    world.record = BOB
    world.login = script.login ?? BOB
    world.token = 'story-login'
    const gate = new Promise<void>((resolve) => {
      held.answer = resolve
    })

    // The frame asked again who is signed in: a sign-in that has moved on from its record is mended as it asks.
    CHECK.mockReset()
    CHECK.mockImplementation(async () => {
      if (script.mends !== false) world.record = world.login
      return { status: 'signed_in', me: { firstName: 'Bob', email: world.record, sections: SECTIONS } }
    })
    DETAILS_READ.mockReset()
    DETAILS_READ.mockImplementation(async () => ({
      kind: 'answer',
      answer: { ...DETAILS, email: world.record, emailChangeStuck: world.login !== world.record && world.login === script.taken },
    }))

    let checkTurn = 0
    CHECK_CALL.mockReset()
    CHECK_CALL.mockImplementation(async (_login, email) => {
      if (script.hold === 'check') await gate
      const said = turnOf(script.check ?? [], checkTurn++, 'free')
      return said === 'free' ? done({ email: email.trim().toLowerCase() }) : said
    })

    let sendTurn = 0
    SEND.mockReset()
    SEND.mockImplementation(async () => {
      if (script.hold === 'send') await gate
      return turnOf(script.send ?? [], sendTurn++, 'sent')
    })

    let confirmTurn = 0
    CONFIRM.mockReset()
    CONFIRM.mockImplementation(async (email) => {
      if (script.hold === 'confirm') await gate
      const said = turnOf(script.confirm ?? [], confirmTurn++, 'confirmed')
      if (said === 'confirmed') {
        world.login = email
        world.token = 'story-login-new'
      }
      return said
    })

    let syncTurn = 0
    SYNC_CALL.mockReset()
    SYNC_CALL.mockImplementation(async () => {
      if (script.hold === 'sync') await gate
      const said = turnOf(script.sync ?? [], syncTurn++, 'changed')
      if (said !== 'changed' && said !== 'lost') return said
      const changed = world.record !== world.login
      world.record = world.login
      return said === 'lost' ? NO_ANSWER : done({ email: world.record, changed })
    })
  }

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: BOB, sections: SECTIONS } },
  check: CHECK,
  logOut: fn(async () => {}),
}

/** The card popup's Stripe (never asked for here: that popup stays shut). */
const NO_STRIPE = fakeStripe()

const meta = {
  title: 'Account/Change email',
  component: AccountShell,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/details' } } },
  args: { children: null },
  render: () => (
    <AccountContext value={ACCOUNT}>
      <main className="flex min-h-dvh flex-col">
        <AccountShell>
          <AccountDetails token={TOKEN} ask={DETAILS_READ} writes={WRITES} cardSeam={NO_STRIPE} emailSeam={SEAM} />
        </AccountShell>
      </main>
    </AccountContext>
  ),
} satisfies Meta<typeof AccountShell>

export default meta
type Story = StoryObj<typeof meta>

type Device = 'desktop' | 'mobile'
const on = (device: Device = 'desktop') => ({ globals: { viewport: { value: device, isRotated: false } } })

// ---------------------------------------------------------------------------------------------------------------------
// What the plays measure and press

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const round = (...numbers: number[]): number[] => numbers.map((number) => Math.round(number))
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
/** Waits until the words' own font is in: a line that wraps, or a button's width, is measured in that font. */
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}
const noSideways = async () => expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
/** How many lines an element's words take (Figma's heights count a line's capitals as 9 or 10, a browser to the fraction: lines are counted, not heights). */
const linesOf = (words: Element): number => {
  const range = document.createRange()
  range.selectNodeContents(words)
  return new Set([...range.getClientRects()].map((line) => Math.round(line.top))).size
}

const popupOf = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-email-change="popup"]') as HTMLElement
const partOf = (popup: HTMLElement, name: string): HTMLElement | null => popup.querySelector<HTMLElement>(`[data-email-change="${name}"]`)
const modalOf = (popup: HTMLElement): HTMLElement => partOf(popup, 'modal') as HTMLElement
const stepOf = (popup: HTMLElement): string | null => modalOf(popup).getAttribute('data-step')
/** The popup's parts top to bottom (not the words kept for a screen reader, which take no room). */
const partsOf = (popup: HTMLElement): HTMLElement[] => [...modalOf(popup).children].filter((part): part is HTMLElement => part instanceof HTMLElement && !part.hasAttribute('data-busy-note'))
/** What a screen reader hears is on its way. */
const busyWords = (popup: HTMLElement): string | null => modalOf(popup).querySelector(':scope > [data-busy-note]')?.textContent ?? null
const newEmailField = (popup: HTMLElement): HTMLInputElement => within(popup).getByRole('textbox', { name: 'New email address' })
const codeBoxes = (popup: HTMLElement): HTMLInputElement[] => within(popup).getAllByRole('textbox', { name: /^Digit \d of 6$/ })
/** The email on Personal info: the press that opens the popup, named by what it does and the address it shows. */
const emailPress = (canvasElement: HTMLElement, email = BOB): Promise<HTMLElement> => within(canvasElement).findByRole('button', { name: `Change email: ${email}` })
const pageForm = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-account-form="details"]') as HTMLElement
/** W92j2: the note under the email on a stuck email change (its look: AccountDetails.stories.tsx, EmailChangeStuck). */
const stuckNote = (canvasElement: HTMLElement): HTMLElement | null => pageForm(canvasElement).querySelector<HTMLElement>('[data-email-stuck]')
const STUCK_WORDS = 'We couldn’t finish changing your email. Please contact us.'

/** The email pressed; gives the popup once its field is there. */
async function opened(canvasElement: HTMLElement): Promise<HTMLElement> {
  const press = await emailPress(canvasElement)
  await fontIn(press)
  await userEvent.click(press)
  const popup = popupOf(canvasElement)
  await within(popup).findByRole('textbox', { name: 'New email address' })
  await fontIn(within(popup).getByRole('heading', { level: 2 }))
  return popup
}

/** An address typed and Send code pressed. */
async function sendTyped(popup: HTMLElement, typed = NEW) {
  const field = newEmailField(popup)
  await userEvent.clear(field)
  await userEvent.type(field, typed)
  await userEvent.click(within(popup).getByRole('button', { name: 'Send code' }))
}

/** The popup opened and a code sent to the new address: at its code step. */
async function codeSent(canvasElement: HTMLElement, typed = NEW): Promise<HTMLElement> {
  const popup = await opened(canvasElement)
  await sendTyped(popup, typed)
  await within(popup).findByRole('group', { name: 'Code from your email' })
  return popup
}

/** Six digits arriving at once in the boxes (pasted, or filled in by the phone). */
async function typeCode(popup: HTMLElement, digits = '123456') {
  await userEvent.click(within(popup).getByRole('textbox', { name: 'Digit 1 of 6' }))
  await userEvent.paste(digits)
}

/** Once it has risen: in the middle of a wider window, 80 down on a phone. */
const risen = async (popup: HTMLElement, device: Device) =>
  waitFor(
    () => {
      const at = device === 'desktop' ? (window.innerHeight - box(popup).height) / 2 : 80
      expect(Math.abs(box(popup).top - at)).toBeLessThan(1)
    },
    { timeout: 3000 }
  )

/** Slid shut. */
const slidAway = async (popup: HTMLElement) => waitFor(() => expect(getComputedStyle(popup).visibility).toBe('hidden'), { timeout: 3000 })

/** Nothing has been asked of Supabase or sent to be written. */
async function nothingSent() {
  await expect(SEND).not.toHaveBeenCalled()
  await expect(CONFIRM).not.toHaveBeenCalled()
  await expect(SYNC_CALL).not.toHaveBeenCalled()
}

/** The popup's frame: Dark, 4px corners, 576 wide in the middle of a wider window; 16 in from a phone's sides, 80 down. Its header 16 inside. */
async function framed(popup: HTMLElement, device: Device, title: string): Promise<{ modal: HTMLElement; inner: number }> {
  const modal = modalOf(popup)
  await risen(popup, device)
  const inner = device === 'desktop' ? 544 : 326
  await expect(round(box(modal).left, box(modal).width)).toEqual(device === 'desktop' ? [(1440 - 576) / 2, 576] : [16, 358])
  await expect([modal.getAttribute('data-theme'), getComputedStyle(modal).borderTopLeftRadius]).toEqual(['dark', '4px'])
  const header = partsOf(popup)[0] as HTMLElement
  await expect(round(box(header).top - box(modal).top, box(header).left - box(modal).left, box(header).width, box(header).height)).toEqual([16, 16, inner, 12])
  await expect(within(header).getByRole('heading', { level: 2 })).toHaveTextContent(title)
  await expect(within(header).getByRole('button', { name: 'Close' })).toBeVisible()
  return { modal, inner }
}

const INTRO = 'Enter your new email address. We’ll send a 6-digit code to it to confirm the change.'
const CODE_NOTE = 'Your email changes once the code is confirmed. Until then, keep using your current email to sign in.'
const WRONG_CODE = 'That code isn’t right or has expired. Check the latest email, or resend a new code.'
const WAIT = 'Please wait a minute before asking for another code.'
const NOT_SENT = 'We couldn’t send your code just now. Nothing has changed. Please try again.'
const NOT_CONFIRMED = 'We couldn’t confirm that your email was updated. Please try again.'

/** A field's height: 16, its capitals and 16. Figma's 42 in Copy 14; 43 on a phone, where what is typed is 16px (WQ252). */
const FIELD_HIGH: Record<Device, number> = { desktop: 42, mobile: 43 }

/**
 * The new email popup as drawn (1180:23962), its parts 32 apart: the intro in Copy 14, the Input "New email address"
 * (empty, 42 high), then Send code and Cancel, the popup's width less 32, 8 apart, 16 from its foot.
 */
async function drawnNewEmail(popup: HTMLElement, device: Device) {
  const { modal, inner } = await framed(popup, device, 'Change email')
  await expect(stepOf(popup)).toBe('email')
  const [header, intro, form] = partsOf(popup) as [HTMLElement, HTMLElement, HTMLElement]
  const [field, buttons] = [form.querySelector('[data-field]') as HTMLElement, partOf(popup, 'buttons') as HTMLElement]
  await expect(intro).toHaveTextContent(INTRO)
  await expect([gap(header, intro), gap(intro, field), gap(field, buttons)]).toEqual([32, 32, 32])
  const input = newEmailField(popup)
  await expect([input.value, input.type, Math.round(box(input).height), Math.round(box(input).width)]).toEqual(['', 'email', FIELD_HIGH[device], inner])
  const [send, cancel] = [within(popup).getByRole('button', { name: 'Send code' }), within(popup).getByRole('button', { name: 'Cancel' })]
  await expect(round(box(send).width, box(cancel).width, box(send).left - box(modal).left)).toEqual([inner, inner, 16])
  await expect([gap(send, cancel), ...round(box(send).height, box(cancel).height)]).toEqual([8, 40, 40])
  await expect(Math.round(box(modal).bottom - box(buttons).bottom)).toBe(16)
}

/** "Sent to …", Change and Resend code (or Code sent): on one line, 8 apart, each trimmed to its capitals (Figma: 9 high). */
async function sentRow(popup: HTMLElement, words: string[]) {
  const row = partOf(popup, 'sent-row') as HTMLElement
  const [sent, change] = [row.querySelector('p') as HTMLElement, within(row).getByRole('button', { name: 'Change' })]
  // The row's own live region (Change and Resend code each carry one too, for what is on its way: empty, and no room taken).
  const last = row.querySelector(':scope > [aria-live]:not([data-busy-note]) > *') as HTMLElement
  const three = [sent, change, last]
  await expect(three.map((one) => one.textContent)).toEqual(words)
  const tops = three.map((one) => Math.round(box(one).top * 2) / 2)
  const bottoms = three.map((one) => Math.round(box(one).bottom * 2) / 2)
  await expect([tops, bottoms]).toEqual([[tops[0], tops[0], tops[0]], [bottoms[0], bottoms[0], bottoms[0]]])
  await expect(round(box(change).left - box(sent).right, box(last).left - box(change).right, box(sent).height)).toEqual([8, 8, 9])
}

/**
 * The code popup as drawn (1399:38299; on a phone 1180:24087), its parts 32 apart: six boxes 8 apart sharing the width,
 * 42 high; "Sent to bob.new@gmail.com" with Change and Resend code; the note in Copy 12 (one line; two on a phone);
 * Cancel the popup's width less 32, 16 from its foot.
 */
async function drawnCode(popup: HTMLElement, device: Device) {
  const { modal, inner } = await framed(popup, device, 'Check your email')
  await expect(stepOf(popup)).toBe('code')
  const [header, code, row, note, cancel] = partsOf(popup) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement]
  await expect([gap(header, code), gap(code, row), gap(row, note), gap(note, cancel)]).toEqual([32, 32, 32, 32])
  const boxes = codeBoxes(popup)
  await expect(boxes).toHaveLength(6)
  await expect(round(box(boxes[0] as HTMLElement).left - box(modal).left, box(modal).right - box(boxes[5] as HTMLElement).right)).toEqual([16, 16])
  await expect(boxes.slice(1).map((one, index) => Math.round(box(one).left - box(boxes[index] as HTMLElement).right))).toEqual([8, 8, 8, 8, 8])
  await expect(new Set(boxes.map((one) => Math.round(box(one).height)))).toEqual(new Set([FIELD_HIGH[device]]))
  await expect(boxes.map((one) => one.value).join('')).toBe('')
  await sentRow(popup, [`Sent to ${NEW}`, 'Change', 'Resend code'])
  await expect(note).toHaveTextContent(CODE_NOTE)
  // Figma's note: one line on a desktop, two on a phone.
  await fontIn(note)
  await expect(linesOf(note)).toBe(device === 'desktop' ? 1 : 2)
  await expect(cancel).toHaveTextContent('Cancel')
  await expect(round(box(cancel).width, box(cancel).height, box(modal).bottom - box(cancel).bottom)).toEqual([inner, 40, 16])
}

/** As it opens: a dialog by its title, the focus in the new email field, the page behind out of reach, nothing sent. */
async function justOpened(canvasElement: HTMLElement, popup: HTMLElement) {
  await expect(within(canvasElement).getByRole('dialog', { name: 'Change email' })).toBe(popup)
  await waitFor(() => expect(document.activeElement).toBe(newEmailField(popup)))
  await expect(pageForm(canvasElement).closest('[inert]')).not.toBeNull()
  await expect(CHECK_CALL).not.toHaveBeenCalled()
  await nothingSent()
}

/** The change made: the popup gone, "Email updated" in the toast, the email showing the new address with the focus back on it. */
async function changed(canvasElement: HTMLElement, popup: HTMLElement) {
  await slidAway(popup)
  await expect(await toastSaid(canvasElement)).toHaveTextContent('Email updated')
  const press = await emailPress(canvasElement, NEW)
  await expect(press).toBeVisible()
  await waitFor(() => expect(document.activeElement).toBe(press))
  await expect(pageForm(canvasElement).closest('[inert]')).toBeNull()
}

// ---------------------------------------------------------------------------------------------------------------------
// The popups as drawn

/**
 * The email pressed on Personal info: the new email popup rises over its shade, the page behind inert, the focus in its
 * field. Drawn on a phone only (1180:23962; G2): here at the code popup's width. Nothing is asked of the Worker or of
 * Supabase until Send code. Left open, for the a11y check.
 */
export const NewEmail: Story = {
  name: 'New email popup',
  ...on(),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await justOpened(canvasElement, popup)
    await drawnNewEmail(popup, 'desktop')
  },
}

/** On a phone, as drawn (1180:23962): 16 in from each side, 80 down; the intro on two lines. Left open, for the a11y check. */
export const NewEmailMobile: Story = {
  name: 'New email popup, on a phone',
  ...on('mobile'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await justOpened(canvasElement, popup)
    await drawnNewEmail(popup, 'mobile')
    const intro = partsOf(popup)[1] as HTMLElement
    await fontIn(intro)
    await expect(linesOf(intro)).toBe(2)
    await noSideways()
  },
}

/**
 * Send code: the Worker is asked whether the address can be the account's (with the login, and the address as typed),
 * then Supabase to send its code to the address as the record would hold it. The code popup (1399:38299): "Check your
 * email", the focus in the first box. Nothing is confirmed or written yet. Left open, for the a11y check.
 */
export const Code: Story = {
  name: 'Code popup',
  ...on(),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement, 'Bob.New@Gmail.com')
    await expect(CHECK_CALL.mock.calls).toEqual([['story-login', 'Bob.New@Gmail.com']])
    await expect(SEND.mock.calls).toEqual([[NEW]])
    await expect(within(canvasElement).getByRole('dialog', { name: 'Check your email' })).toBe(popup)
    await waitFor(() => expect(document.activeElement).toBe(codeBoxes(popup)[0]))
    await drawnCode(popup, 'desktop')
    await expect(CONFIRM).not.toHaveBeenCalled()
    await expect(SYNC_CALL).not.toHaveBeenCalled()
  },
}

/** On a phone, as drawn (1180:24087): the note on two lines. Left open, for the a11y check. */
export const CodeMobile: Story = {
  name: 'Code popup, on a phone',
  ...on('mobile'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await drawnCode(popup, 'mobile')
    await noSideways()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// The change

/**
 * The six digits, once all are in, are confirmed with Supabase against the NEW address: the one the code went to, as
 * the Worker's check answered it (here it was typed with capitals), never the field's own text. Then the record's
 * update is sent with the new session's token and a press key, and nothing else: no address, no customer (the Worker
 * reads the address from the sign-in). The popup closes, the toast says "Email updated", the email shows the new address
 * with the focus back on it, and the frame asks again who is signed in.
 */
export const Changed: Story = {
  name: 'The email changed',
  ...on(),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement, 'Bob.New@Gmail.com')
    await typeCode(popup)
    await waitFor(() => expect(CONFIRM.mock.calls).toEqual([[NEW, '123456']]))
    await changed(canvasElement, popup)
    await expect(CONFIRM).toHaveBeenCalledTimes(1)
    await expect(SYNC_CALL).toHaveBeenCalledTimes(1)
    const sent = SYNC_CALL.mock.calls[0] as unknown[]
    await expect(sent).toHaveLength(2)
    await expect(sent[0]).toBe('story-login-new')
    await expect(String(sent[1]).length).toBeGreaterThanOrEqual(16)
    await expect(CHECK).toHaveBeenCalledTimes(1)
    await expect(within(canvasElement).queryByRole('button', { name: `Change email: ${BOB}` })).toBeNull()
  },
}

/** On a phone: the same, the toast and the new address in the column. */
export const ChangedMobile: Story = {
  name: 'The email changed, on a phone',
  ...on('mobile'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await changed(canvasElement, popup)
    await noSideways()
  },
}

/**
 * The record held the address already (the frame's own look at who is signed in mended it a moment before the press):
 * the Worker answers `changed: false`, and the page says the same.
 */
export const ChangedByTheMend: Story = {
  name: 'The email changed, the record already following',
  ...on(),
  beforeEach: fresh({ sync: [done({ email: NEW, changed: false })] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await changed(canvasElement, popup)
  },
}

/**
 * The sign-in has the new address already (a change confirmed before, whose record never followed): Supabase sends no
 * code, so there is no code step: the record's update is sent at once.
 */
export const AlreadyConfirmed: Story = {
  name: 'The sign-in has the address already: no code',
  ...on(),
  beforeEach: fresh({ login: NEW, send: ['already'] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await sendTyped(popup)
    await changed(canvasElement, popup)
    await expect(CONFIRM).not.toHaveBeenCalled()
    await expect(SYNC_CALL).toHaveBeenCalledTimes(1)
    await expect(within(popup).queryByRole('group', { name: 'Code from your email' })).toBeNull()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Send code refused (before any code is sent)

/**
 * Send code refused: the words under the field (8 beneath, in Text/Error), the field in its error state and tied to
 * them, the popup still at its first step. `asked`: whether Supabase was asked at all. Left open, for the a11y check.
 */
const refusedAtSend = (script: Script, words: string, asked: boolean, device: Device = 'desktop'): Pick<Story, 'globals' | 'beforeEach' | 'play'> => ({
  ...on(device),
  beforeEach: fresh(script),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await sendTyped(popup)
    const line = await within(popup).findByText(words)
    const field = newEmailField(popup)
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await expect(field.getAttribute('aria-describedby')).toContain(line.id)
    await expect(gap(field, line)).toBe(8)
    await expect(stepOf(popup)).toBe('email')
    await expect(SEND).toHaveBeenCalledTimes(asked ? 1 : 0)
    await expect(CONFIRM).not.toHaveBeenCalled()
    await expect(SYNC_CALL).not.toHaveBeenCalled()
    // Answered: the buttons can be pressed again, and the popup closed.
    await expect(within(popup).getByRole('button', { name: 'Send code' })).not.toHaveAttribute('aria-busy')
    await expect(within(popup).getByRole('button', { name: 'Cancel' })).toBeEnabled()
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    if (device === 'mobile') await noSideways()
  },
})

/** Another customer holds the address (the Worker's check, in any case): its words; Supabase is never asked, so no code is sent. */
export const AddressTaken: Story = { name: 'Send code refused: the address is taken', ...refusedAtSend({ check: [EMAIL_TAKEN] }, EMAIL_TAKEN.message, false) }

/** On a phone: the words wrap in the popup's width. */
export const AddressTakenMobile: Story = { name: 'Send code refused: the address is taken, on a phone', ...refusedAtSend({ check: [EMAIL_TAKEN] }, EMAIL_TAKEN.message, false, 'mobile') }

/** The address is the one the account has already. */
export const SameAddress: Story = { name: 'Send code refused: their own address', ...refusedAtSend({ check: [EMAIL_SAME] }, EMAIL_SAME.message, false) }

/** What was typed can't be an email address (the Worker's rule, the checkout's words). */
export const NotAnAddress: Story = { name: 'Send code refused: not an address', ...refusedAtSend({ check: [EMAIL_INVALID] }, EMAIL_INVALID.message, false) }

/** While `customer_email` is off: refused in the Worker's words before any code is sent. */
export const SwitchedOff: Story = { name: 'Send code refused: switched off', ...refusedAtSend({ check: [EMAIL_OFF] }, EMAIL_OFF.message, false) }

/** Too many checks from the caller's address in a minute. */
export const TooManyTries: Story = { name: 'Send code refused: too many tries', ...refusedAtSend({ check: [EMAIL_TOO_MANY_TRIES] }, EMAIL_TOO_MANY_TRIES.message, false) }

/** The check got no answer: the page's own words; nothing is asked of Supabase. */
export const CheckNotAnswered: Story = { name: 'Send code: the check not answered', ...refusedAtSend({ check: [NO_ANSWER] }, NOT_SENT, false) }

/** No customer holds the address, but another sign-in does (Supabase's refusal): the same words as the Worker's. */
export const TakenBySignIn: Story = { name: 'Send code refused: another sign-in has the address', ...refusedAtSend({ send: ['taken'] }, EMAIL_TAKEN.message, true) }

/** Supabase's own wait between codes, for an address no code of this opening went to. */
export const WaitBetweenCodes: Story = { name: 'Send code refused: too soon after the last code', ...refusedAtSend({ send: ['too_soon'] }, WAIT, true) }

/** Supabase won't take the address (the Worker's check did). */
export const AddressNotTaken: Story = { name: 'Send code refused: Supabase won’t take the address', ...refusedAtSend({ send: ['invalid_email'] }, EMAIL_INVALID.message, true) }

/** Supabase gave no answer: nothing has changed. */
export const CodeNotSent: Story = { name: 'Send code: the code not sent', ...refusedAtSend({ send: ['fault'] }, NOT_SENT, true) }

/** An empty field is never sent to be judged: the words at once, and the Worker isn't asked. */
export const EmptyField: Story = {
  name: 'Send code with nothing typed',
  ...on(),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Send code' }))
    await expect(await within(popup).findByText('Enter a valid email address.')).toBeVisible()
    await expect(CHECK_CALL).not.toHaveBeenCalled()
    await nothingSent()
  },
}

/** The words go as the address is typed again; a free address then gets its code. Enter in the field sends, as the button. */
export const TakenThenAnother: Story = {
  name: 'Send code refused, then another address',
  ...on(),
  beforeEach: fresh({ check: [EMAIL_TAKEN, 'free'] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await sendTyped(popup, 'olive@gmail.com')
    await within(popup).findByText(EMAIL_TAKEN.message)
    const field = newEmailField(popup)
    await userEvent.clear(field)
    await expect(within(popup).queryByText(EMAIL_TAKEN.message)).toBeNull()
    await expect(field).toHaveAttribute('aria-invalid', 'false')
    await userEvent.type(field, `${NEW}{Enter}`)
    await within(popup).findByRole('group', { name: 'Code from your email' })
    await expect(CHECK_CALL.mock.calls.map(([, typed]) => typed)).toEqual(['olive@gmail.com', NEW])
    await expect(SEND.mock.calls).toEqual([[NEW]])
  },
}

/** A login the Worker won't take: the popup closes and the frame asks again who is signed in; nothing is asked of Supabase. */
export const SignedOutAtCheck: Story = {
  name: 'Send code: signed out',
  ...on(),
  beforeEach: fresh({ check: [SIGNED_OUT] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await sendTyped(popup)
    await slidAway(popup)
    await expect(CHECK).toHaveBeenCalledTimes(1)
    await nothingSent()
  },
}

/** Supabase has no session for this browser: the same. */
export const SignedOutAtSend: Story = {
  name: 'Send code: no session',
  ...on(),
  beforeEach: fresh({ send: ['signed_out'] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await sendTyped(popup)
    await slidAway(popup)
    await expect(CHECK).toHaveBeenCalledTimes(1)
    await expect(SYNC_CALL).not.toHaveBeenCalled()
  },
}

/**
 * WQ109: while the check and the code's sending are on their way, Send code shows the loading ring and can't be pressed
 * again, Cancel is unavailable, and Esc, Close and the shade don't close the popup (its answer must be seen). Left open
 * while it waits, for the a11y check.
 */
export const Sending: Story = {
  name: 'Send code on its way',
  ...on(),
  beforeEach: fresh({ hold: 'check' }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await sendTyped(popup)
    const send = within(popup).getByRole('button', { name: 'Send code' })
    await waitFor(() => expect(send).toHaveAttribute('aria-busy', 'true'))
    await expect(send.querySelector('[data-spinner]')).not.toBeNull()
    await expect(busyWords(popup)).toBe('Sending your code')
    await expect(within(popup).getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await expect(within(popup).getByRole('button', { name: 'Close' })).toHaveAttribute('aria-disabled', 'true')
    // A second press, Esc, Close and the shade: nothing more is sent, and it stays open.
    await userEvent.click(send)
    await userEvent.keyboard('{Escape}')
    await userEvent.click(within(popup).getByRole('button', { name: 'Close' }))
    await userEvent.click(canvasElement.querySelector('[data-email-change="layer"]') as HTMLElement)
    await expect(CHECK_CALL).toHaveBeenCalledTimes(1)
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(stepOf(popup)).toBe('email')
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// The code step

/**
 * A wrong or expired code (Supabase says both alike): every box in its error state, the sign-in popup's words 8
 * beneath, read with each box. Nothing is written. Left open, for the a11y check.
 */
const wrongCode = (device: Device): Pick<Story, 'globals' | 'beforeEach' | 'play'> => ({
  ...on(device),
  beforeEach: fresh({ confirm: ['wrong'] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup, '111111')
    const words = await within(popup).findByText(WRONG_CODE)
    const boxes = codeBoxes(popup)
    await expect(boxes.every((one) => one.getAttribute('aria-invalid') === 'true' && one.getAttribute('aria-describedby') === words.id)).toBe(true)
    await expect(Math.round(box(words).top - box(boxes[0] as HTMLElement).bottom)).toBe(8)
    await expect(CONFIRM.mock.calls).toEqual([[NEW, '111111']])
    await expect(SYNC_CALL).not.toHaveBeenCalled()
    await expect(stepOf(popup)).toBe('code')
    // The row under it is as it was, 32 beneath the words.
    await sentRow(popup, [`Sent to ${NEW}`, 'Change', 'Resend code'])
    await expect(gap(words, partOf(popup, 'sent-row') as HTMLElement)).toBe(32)
    if (device === 'mobile') await noSideways()
  },
})

export const WrongCode: Story = { name: 'Code popup, wrong or expired code', ...wrongCode('desktop') }
export const WrongCodeMobile: Story = { name: 'Code popup, wrong or expired code, on a phone', ...wrongCode('mobile') }

/** The words go as the code is typed again, and the right code then changes the email. */
export const WrongThenRight: Story = {
  name: 'Code popup, wrong code then the right one',
  ...on(),
  beforeEach: fresh({ confirm: ['wrong', 'confirmed'] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup, '111111')
    await within(popup).findByText(WRONG_CODE)
    const last = codeBoxes(popup)[5] as HTMLElement
    await userEvent.click(last)
    await userEvent.keyboard('{Backspace}')
    await expect(within(popup).queryByText(WRONG_CODE)).toBeNull()
    await expect(codeBoxes(popup).every((one) => one.getAttribute('aria-invalid') === 'false')).toBe(true)
    await userEvent.keyboard('2')
    await changed(canvasElement, popup)
    await expect(CONFIRM.mock.calls).toEqual([
      [NEW, '111111'],
      [NEW, '111112'],
    ])
  },
}

/** The code's check got no answer: the page's words (the boxes not in error); nothing is written. Left open, for the a11y check. */
export const CodeNotChecked: Story = {
  name: 'Code popup, the code not checked',
  ...on(),
  beforeEach: fresh({ confirm: ['fault'] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await expect(await within(popup).findByText('We couldn’t check your code just now. Please try again.')).toBeVisible()
    await expect(codeBoxes(popup).every((one) => one.getAttribute('aria-invalid') === 'false')).toBe(true)
    await expect(SYNC_CALL).not.toHaveBeenCalled()
  },
}

/** Supabase's limit on tries at the code: its wait. */
export const CodeTooManyTries: Story = {
  name: 'Code popup, too many tries at the code',
  ...on(),
  beforeEach: fresh({ confirm: ['too_soon'] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await expect(await within(popup).findByText(WAIT)).toBeVisible()
    await expect(SYNC_CALL).not.toHaveBeenCalled()
  },
}

/**
 * Resend code: Supabase is asked for the change again (a new code, to the same address), the boxes are emptied, and
 * "Code sent" stands in Resend code's place for 6 seconds, when Resend code comes back.
 */
export const Resent: Story = {
  name: 'Code popup, code resent',
  ...on(),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await userEvent.click(codeBoxes(popup)[0] as HTMLElement)
    await userEvent.keyboard('12')
    await userEvent.click(within(popup).getByRole('button', { name: 'Resend code' }))
    await within(popup).findByText('Code sent')
    await expect(SEND.mock.calls).toEqual([[NEW], [NEW]])
    await expect(within(popup).queryByRole('button', { name: 'Resend code' })).toBeNull()
    await expect(codeBoxes(popup).map((one) => one.value).join('')).toBe('')
    await sentRow(popup, [`Sent to ${NEW}`, 'Change', 'Code sent'])
    await expect(CHECK_CALL).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(within(popup).getByRole('button', { name: 'Resend code' })).toBeVisible(), { timeout: 8000 })
    await expect(within(popup).queryByText('Code sent')).toBeNull()
  },
}

/** Resend code inside Supabase's wait: its words under the boxes; Resend code stays. Left open, for the a11y check. */
export const ResendTooSoon: Story = {
  name: 'Code popup, resend too soon',
  ...on(),
  beforeEach: fresh({ send: ['sent', 'too_soon'] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Resend code' }))
    const words = await within(popup).findByText(WAIT)
    await expect(Math.round(box(words).top - box(codeBoxes(popup)[0] as HTMLElement).bottom)).toBe(8)
    await expect(codeBoxes(popup).every((one) => one.getAttribute('aria-invalid') === 'false')).toBe(true)
    await expect(within(popup).getByRole('button', { name: 'Resend code' })).toBeVisible()
    await expect(within(popup).queryByText('Code sent')).toBeNull()
  },
}

/**
 * Resend code once the sign-in has the new address already (the code was typed in another tab of this browser):
 * Supabase sends nothing more, so nothing says a code was sent and none is waited for: the record's update is sent at
 * once, with the new session's token, and the email is changed.
 */
export const ResendFindsItConfirmed: Story = {
  name: 'Code popup, resend once the code was confirmed in another tab',
  ...on(),
  beforeEach: fresh({ send: ['sent', 'already'] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    // The other tab's doing: the sign-in holds the new address, and this browser its new session.
    world.login = NEW
    world.token = 'story-login-new'
    await userEvent.click(within(popup).getByRole('button', { name: 'Resend code' }))
    await changed(canvasElement, popup)
    await expect(SEND.mock.calls).toEqual([[NEW], [NEW]])
    await expect(CONFIRM).not.toHaveBeenCalled()
    await expect(SYNC_CALL).toHaveBeenCalledTimes(1)
    await expect((SYNC_CALL.mock.calls[0] as unknown[])[0]).toBe('story-login-new')
  },
}

/**
 * Change: back to the address, as it was typed, the focus in its field. Inside Supabase's wait, another address is told
 * to wait; the address the code went to goes back to the code step (that code still stands), with no words.
 */
export const ChangeAddress: Story = {
  name: 'Code popup, Change',
  ...on(),
  beforeEach: fresh({ send: ['sent', 'too_soon'] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Change' }))
    const field = await within(popup).findByRole('textbox', { name: 'New email address' })
    await expect(field).toHaveValue(NEW)
    await waitFor(() => expect(document.activeElement).toBe(field))
    await expect(within(canvasElement).getByRole('dialog', { name: 'Change email' })).toBe(popup)

    await sendTyped(popup, 'bob.other@gmail.com')
    await expect(await within(popup).findByText(WAIT)).toBeVisible()
    await expect(stepOf(popup)).toBe('email')

    await sendTyped(popup, NEW)
    await within(popup).findByRole('group', { name: 'Code from your email' })
    await expect(within(popup).queryByText(WAIT)).toBeNull()
    await sentRow(popup, [`Sent to ${NEW}`, 'Change', 'Resend code'])
    await expect(SEND.mock.calls).toEqual([[NEW], ['bob.other@gmail.com'], [NEW]])
    await expect(CONFIRM).not.toHaveBeenCalled()
  },
}

/**
 * WQ109: while the code is checked the loading ring stands in Resend code's place (the step's one action), Change and
 * Cancel are unavailable, and the popup can't be closed. Left open while it waits, for the a11y check.
 */
export const Checking: Story = {
  name: 'Code popup, the code being checked',
  ...on(),
  beforeEach: fresh({ hold: 'confirm' }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    const resend = within(popup).getByRole('button', { name: 'Resend code' })
    await waitFor(() => expect(resend).toHaveAttribute('aria-busy', 'true'))
    await expect(resend.querySelector('[data-spinner]')).not.toBeNull()
    await expect(busyWords(popup)).toBe('Checking your code')
    await expect(within(popup).getByRole('button', { name: 'Change' })).toHaveAttribute('aria-disabled', 'true')
    await expect(within(popup).getByRole('button', { name: 'Cancel' })).toBeDisabled()
    // Esc, Change and Resend code: nothing more is sent, and it stays open at its code.
    await userEvent.keyboard('{Escape}')
    await userEvent.click(within(popup).getByRole('button', { name: 'Change' }))
    await userEvent.click(resend)
    await expect([stepOf(popup), getComputedStyle(popup).visibility]).toEqual(['code', 'visible'])
    await expect(SEND).toHaveBeenCalledTimes(1)
    await expect(CONFIRM).toHaveBeenCalledTimes(1)
  },
}

/** The same while the record is updated, once the code is confirmed: "Updating your email" for a screen reader. Left open while it waits. */
export const Updating: Story = {
  name: 'Code popup, the record being updated',
  ...on(),
  beforeEach: fresh({ hold: 'sync' }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await waitFor(() => expect(busyWords(popup)).toBe('Updating your email'))
    await expect(within(popup).getByRole('button', { name: 'Resend code' })).toHaveAttribute('aria-busy', 'true')
    await userEvent.keyboard('{Escape}')
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(SYNC_CALL).toHaveBeenCalledTimes(1)
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// The code confirmed, the record not yet following (not drawn)

/** The popup's last step: the words in Copy 14, read out at once; Try again (when pressing again can change it) and Close, 8 apart. */
async function unfinished(canvasElement: HTMLElement, popup: HTMLElement, words: string, again: boolean, device: Device = 'desktop') {
  const line = await within(popup).findByRole('alert')
  await expect(line).toHaveTextContent(words)
  await expect(stepOf(popup)).toBe('finish')
  const { modal, inner } = await framed(popup, device, 'Change email')
  await expect(within(canvasElement).getByRole('dialog', { name: 'Change email' })).toBe(popup)
  const [header, , buttons] = partsOf(popup) as [HTMLElement, HTMLElement, HTMLElement]
  await expect([gap(header, line), gap(line, buttons), Math.round(box(modal).bottom - box(buttons).bottom)]).toEqual([32, 32, 16])
  await expect(within(buttons).queryAllByRole('button').map((button) => button.textContent)).toEqual(again ? ['Try again', 'Close'] : ['Close'])
  await expect(within(buttons).getAllByRole('button').map((button) => Math.round(box(button).width))).toEqual(again ? [inner, inner] : [inner])
  // The boxes that had the focus have gone: it stays in the popup, on Close.
  await waitFor(() => expect(document.activeElement).toBe(within(header).getByRole('button', { name: 'Close' })))
  await expect(within(popup).queryByRole('group', { name: 'Code from your email' })).toBeNull()
}

/**
 * The record's update got no answer: it may have gone through, so the words never say nothing changed. Try again and
 * Close. Left open, for the a11y check.
 */
export const UpdateNotAnswered: Story = {
  name: 'After the code: the update not answered',
  ...on(),
  beforeEach: fresh({ sync: [NO_ANSWER] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await unfinished(canvasElement, popup, NOT_CONFIRMED, true)
  },
}

/** On a phone: the words wrap in the popup's width. Left open, for the a11y check. */
export const UpdateNotAnsweredMobile: Story = {
  name: 'After the code: the update not answered, on a phone',
  ...on('mobile'),
  beforeEach: fresh({ sync: [NO_ANSWER] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await unfinished(canvasElement, popup, NOT_CONFIRMED, true, 'mobile')
    await noSideways()
  },
}

/** Try again after no answer is the same press, with its key: the Worker answers what it did. Then the email is changed. */
export const TryAgainSamePress: Story = {
  name: 'After the code: Try again is the same press',
  ...on(),
  beforeEach: fresh({ sync: [NO_ANSWER, 'changed'] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await unfinished(canvasElement, popup, NOT_CONFIRMED, true)
    await userEvent.click(within(popup).getByRole('button', { name: 'Try again' }))
    await changed(canvasElement, popup)
    const [first, second] = SYNC_CALL.mock.calls as unknown as [string, string][]
    await expect(SYNC_CALL).toHaveBeenCalledTimes(2)
    await expect([first?.[0], second?.[0]]).toEqual(['story-login-new', 'story-login-new'])
    await expect(second?.[1]).toBe(first?.[1])
    // The code was confirmed once: it is never asked for again.
    await expect(CONFIRM).toHaveBeenCalledTimes(1)
  },
}

/** A refusal the Worker says to try again (the database rolled the press back): its words; Try again is a new press, with a new key. */
export const TryAgainNewPress: Story = {
  name: 'After the code: refused, then tried again',
  ...on(),
  beforeEach: fresh({ sync: [EMAIL_TRY_AGAIN, 'changed'] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await unfinished(canvasElement, popup, EMAIL_TRY_AGAIN.message, true)
    await userEvent.click(within(popup).getByRole('button', { name: 'Try again' }))
    await changed(canvasElement, popup)
    const [first, second] = SYNC_CALL.mock.calls as unknown as [string, string][]
    await expect(second?.[1]).not.toBe(first?.[1])
  },
}

/**
 * The record changed and its answer never came. Closed, the page asks who is signed in again (where a record behind
 * its sign-in is mended) and reads the email again: it shows the new address and says "Email updated".
 */
export const UpdateLost: Story = {
  name: 'After the code: the answer lost, then closed',
  ...on(),
  beforeEach: fresh({ sync: ['lost'] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await unfinished(canvasElement, popup, NOT_CONFIRMED, true)
    const reads = DETAILS_READ.mock.calls.length
    await userEvent.click(within(partOf(popup, 'buttons') as HTMLElement).getByRole('button', { name: 'Close' }))
    await changed(canvasElement, popup)
    await expect(CHECK).toHaveBeenCalledTimes(1)
    await expect(DETAILS_READ).toHaveBeenCalledTimes(reads + 1)
  },
}

/**
 * The same with no code step (the sign-in had the new address already, so the update was sent at once): its answer
 * lost, then closed. The page asks who is signed in and reads the email again, as after a code.
 */
export const AlreadyConfirmedUpdateLost: Story = {
  name: 'The sign-in has the address already: the answer lost, then closed',
  ...on(),
  beforeEach: fresh({ login: NEW, send: ['already'], sync: ['lost'] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await sendTyped(popup)
    await unfinished(canvasElement, popup, NOT_CONFIRMED, true)
    await userEvent.click(within(partOf(popup, 'buttons') as HTMLElement).getByRole('button', { name: 'Close' }))
    await changed(canvasElement, popup)
    await expect(CHECK).toHaveBeenCalledTimes(1)
    await expect(CONFIRM).not.toHaveBeenCalled()
  },
}

/**
 * Another customer took the address between the code and the press: the sign-in has the new address and the record the
 * old one, which only the club can put right. The Worker's words, and Close alone (pressing again would change
 * nothing). Left open, for the a11y check.
 */
export const TakenAfterCode: Story = {
  name: 'After the code: the address taken meanwhile',
  ...on(),
  beforeEach: fresh({ sync: [EMAIL_TAKEN_AFTER_CODE], mends: false, taken: NEW }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await unfinished(canvasElement, popup, EMAIL_TAKEN_AFTER_CODE.message, false)
  },
}

/** On a phone: the words wrap in the popup's width. Left open, for the a11y check. */
export const TakenAfterCodeMobile: Story = {
  name: 'After the code: the address taken meanwhile, on a phone',
  ...on('mobile'),
  beforeEach: fresh({ sync: [EMAIL_TAKEN_AFTER_CODE], mends: false, taken: NEW }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await unfinished(canvasElement, popup, EMAIL_TAKEN_AFTER_CODE.message, false, 'mobile')
    await noSideways()
  },
}

/**
 * Closed from there: the frame asks who is signed in, the record is as it was, so the email is unchanged and nothing says
 * it was updated. W92j2 (WQ246): the email read again says the change is stuck, so its note shows under the email at
 * once ("We couldn’t finish changing your email. Please contact us.").
 */
export const TakenAfterCodeClosed: Story = {
  name: 'After the code: the address taken meanwhile, then closed',
  ...on(),
  beforeEach: fresh({ sync: [EMAIL_TAKEN_AFTER_CODE], mends: false, taken: NEW }),
  play: async ({ canvasElement }) => {
    await emailPress(canvasElement, BOB)
    await expect(stuckNote(canvasElement)).toBeNull()
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await unfinished(canvasElement, popup, EMAIL_TAKEN_AFTER_CODE.message, false)
    await userEvent.keyboard('{Escape}')
    await slidAway(popup)
    await waitFor(() => expect(CHECK).toHaveBeenCalledTimes(1))
    const press = await emailPress(canvasElement, BOB)
    await waitFor(() => expect(document.activeElement).toBe(press))
    await expect(toastSaysNow(canvasElement)).toBe('')
    await expect(canvasElement.querySelector('[data-toast]')).toBeNull()
    await waitFor(() => expect(stuckNote(canvasElement)).toHaveTextContent(STUCK_WORDS))
    await expect(press.getAttribute('aria-describedby')).toContain((stuckNote(canvasElement) as HTMLElement).id)
  },
}

/**
 * W92j2 (WQ246): a stuck change (the sign-in at an address another customer's record holds; the note under the email
 * from the first read), then a change to an address no one holds: the record follows the sign-in again, so once
 * "Email updated" shows the note has gone.
 */
export const StuckThenChanged: Story = {
  name: 'A stuck email change, then a change that finishes',
  ...on(),
  beforeEach: fresh({ login: TAKEN, taken: TAKEN, mends: false }),
  play: async ({ canvasElement }) => {
    await emailPress(canvasElement, BOB)
    await expect(stuckNote(canvasElement)).toHaveTextContent(STUCK_WORDS)
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await changed(canvasElement, popup)
    await expect(stuckNote(canvasElement)).toBeNull()
  },
}

/** While `customer_email` is switched off between the check and the press: the Worker's words, with Try again. */
export const UpdateSwitchedOff: Story = {
  name: 'After the code: switched off',
  ...on(),
  beforeEach: fresh({ sync: [EMAIL_OFF] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await unfinished(canvasElement, popup, EMAIL_OFF.message, true)
  },
}

/** A login the Worker won't take for the update: the popup closes, and the frame asks who is signed in (the record is mended as they sign in). */
export const SignedOutAtUpdate: Story = {
  name: 'After the code: signed out',
  ...on(),
  beforeEach: fresh({ sync: [SIGNED_OUT] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    await typeCode(popup)
    await slidAway(popup)
    await expect(CHECK).toHaveBeenCalledTimes(1)
    await expect(toastSaysNow(canvasElement)).toBe('')
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Closing

/**
 * Before anything is confirmed, Esc, Close, Cancel and the shade each close the popup with nothing changed, the focus
 * back on the email. Opened again it starts afresh: the first step, its field empty.
 */
export const Closes: Story = {
  name: 'Closing, and opening again',
  ...on(),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const press = await emailPress(canvasElement)
    const closedBy = async (close: (popup: HTMLElement) => Promise<void>, atCode: boolean) => {
      const popup = atCode ? await codeSent(canvasElement) : await opened(canvasElement)
      if (!atCode) await userEvent.type(newEmailField(popup), 'bob.n')
      await close(popup)
      await slidAway(popup)
      await waitFor(() => expect(document.activeElement).toBe(press))
      await expect(pageForm(canvasElement).closest('[inert]')).toBeNull()
    }
    await closedBy(async () => void (await userEvent.keyboard('{Escape}')), false)
    await closedBy(async (popup) => void (await userEvent.click(within(popup).getByRole('button', { name: 'Close' }))), false)
    await closedBy(async (popup) => void (await userEvent.click(within(popup).getByRole('button', { name: 'Cancel' }))), true)
    await closedBy(async () => void (await userEvent.click(canvasElement.querySelector('[data-email-change="layer"]') as HTMLElement)), true)

    // Afresh: the first step, nothing typed, no words.
    const popup = await opened(canvasElement)
    await expect([stepOf(popup), newEmailField(popup).value]).toEqual(['email', ''])
    await expect(CONFIRM).not.toHaveBeenCalled()
    await expect(SYNC_CALL).not.toHaveBeenCalled()
    await expect(CHECK).not.toHaveBeenCalled()
    await expect(press).toHaveTextContent(`Change email: ${BOB}`)
    await expect(canvasElement.querySelector('[data-toast]')).toBeNull()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92z2: the W92z audit's M-a11y 3, 4 and 6

/** Where the code's message goes: the element a screen reader listens to, under the six boxes. */
const codeMessagePlace = (popup: HTMLElement): HTMLElement => (codeBoxes(popup)[0] as HTMLElement).closest('[data-code-input]')?.nextElementSibling as HTMLElement

/**
 * M-a11y 3: a wrong code is read out, and the first box takes the focus (as Close your account's). The message's place
 * is in the page, drawn and empty, before its words: it was not displayed until it had them, which a screen reader
 * often skips. Empty, it takes no room: the row under the boxes is 32 beneath them, as drawn.
 */
export const WrongCodeReadOut: Story = {
  name: 'Code popup, wrong code: read out, and the first box has the focus (W92z2)',
  ...on(),
  beforeEach: fresh({ confirm: ['wrong'] }),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    const place = codeMessagePlace(popup)
    await expect([place.getAttribute('aria-live'), place.textContent, heardNow(place), Math.round(box(place).height)]).toEqual(['assertive', '', true, 0])
    await expect(gap(codeBoxes(popup)[0] as HTMLElement, partOf(popup, 'sent-row') as HTMLElement)).toBe(32)
    const arrives = whenWordsArrive(place)
    await typeCode(popup, '111111')
    await expect(await arrives).toEqual({ words: WRONG_CODE, heard: true })
    await waitFor(() => expect(document.activeElement).toBe(codeBoxes(popup)[0]))
  },
}

/** M-a11y 4: Resend code pressed by keyboard. Its link goes ("Code sent" stands there), so the first box takes the focus: it used to drop to the page. */
export const ResentByKeyboard: Story = {
  name: 'Code popup, code resent by keyboard: the first box has the focus (W92z2)',
  ...on(),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await codeSent(canvasElement)
    within(popup).getByRole('button', { name: 'Resend code' }).focus()
    await userEvent.keyboard('{Enter}')
    await within(popup).findByText('Code sent')
    await waitFor(() => expect(document.activeElement).toBe(codeBoxes(popup)[0]))
  },
}

/**
 * M-a11y 6: the keyboard's ring on the popup's fields (2px, 2px out) is whole: nothing they stand in cuts it off. The
 * new email's field, then each of the code's six boxes.
 */
const ringsWhole = (device: 'desktop' | 'mobile' | 'w320'): Pick<Story, 'globals' | 'beforeEach' | 'play'> => ({
  globals: { viewport: { value: device, isRotated: false } },
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const ringOf = (field: Element): string[] => [getComputedStyle(field).outlineStyle, getComputedStyle(field).outlineWidth, getComputedStyle(field).outlineOffset]
    const popup = await opened(canvasElement)
    await risen(popup, device === 'desktop' ? 'desktop' : 'mobile')
    // By keyboard: Tab says so, and the field then has the focus.
    await userEvent.tab()
    const field = newEmailField(popup)
    field.focus()
    await expect([ringOf(field), ringCutOffBy(field)]).toEqual([['solid', '2px', '2px'], []])
    await sendTyped(popup)
    await within(popup).findByRole('group', { name: 'Code from your email' })
    await userEvent.tab()
    for (const one of codeBoxes(popup)) {
      one.focus()
      await expect([ringOf(one), ringCutOffBy(one)]).toEqual([['solid', '2px', '2px'], []])
    }
  },
})

export const RingsWhole: Story = { name: 'The keyboard’s ring on the fields is whole (W92z2)', ...ringsWhole('desktop') }
export const RingsWholeMobile: Story = { name: 'The keyboard’s ring on the fields is whole, on a phone (W92z2)', ...ringsWhole('mobile') }
export const RingsWholeNarrow: Story = { name: 'The keyboard’s ring on the fields is whole, at 320 (W92z2)', ...ringsWhole('w320') }
