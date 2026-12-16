import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'

import { painted, zoomedInto } from '@/components/ui/story-kit'
import { CONTACT_COPY as COPY, type ContactSent, type SendContactMessage } from '@/lib/contact/form'
import { CONTACT_SUBJECTS } from '@/lib/contact/subjects'

import { ContactForm } from './ContactForm'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near, tenth } from './story-parts'

// Figma's Contact page (03 Designs - Stage 2: 1340:37535, and 1340:37538 on a phone): the form and the info under it
// ("Page", 1454:60530). Figma draws the form empty; its other states are brief W102's. The Worker's route is each story's
// own stand-in, which notes what it was sent.

type Sent = Parameters<SendContactMessage>
let sent: Sent[] = []

type Frame = {
  answers?: readonly (ContactSent | 'held')[]
  /** Turnstile's token for each press; null: its check didn't pass. */
  token?: string | null
}
/** The route's stand-in: one answer for each press, the last again once they run out; `held`: no answer yet. */
function route(answers: readonly (ContactSent | 'held')[]): SendContactMessage {
  return async (...press) => {
    sent.push(press)
    const answer = answers[Math.min(sent.length - 1, answers.length - 1)] ?? 'sent'
    return answer === 'held' ? new Promise<ContactSent>(() => {}) : answer
  }
}

const EMAIL = 'info@thepaddockwellnessclub.co.uk'

function Page({ answers = ['sent'], token = 'a-token' }: Frame) {
  return (
    <ContactForm
      email={EMAIL}
      phone={{ text: '07484754422', href: 'tel:07484754422' }}
      address={{ lines: ['The Paddock, Old Town,', 'Hebden Bridge, HX7 8SW'], href: 'https://www.google.com/maps/search/?api=1&query=The%20Paddock' }}
      send={route(answers)}
      askToken={async () => token}
    />
  )
}

const at = (query: Record<string, string> = {}) => ({ nextjs: { appDirectory: true, navigation: { pathname: '/contact', query } } })

const meta = {
  title: 'Modules/Content/ContactForm',
  component: Page,
  parameters: { padded: false, layout: 'fullscreen', ...at() },
  beforeEach: () => {
    sent = []
  },
} satisfies Meta<typeof Page>

export default meta
type Story = StoryObj<typeof meta>
type Canvas = ReturnType<typeof within>

const field = (canvas: Canvas, name: string) => canvas.getByRole('textbox', { name })
const subjectOf = (canvas: Canvas) => canvas.getByRole('combobox', { name: COPY.subject })
const sendOf = (canvas: Canvas) => canvas.getByRole('button', { name: COPY.send })

/** Everything that is needed, and an order number. */
async function fill(canvas: Canvas) {
  await userEvent.type(field(canvas, COPY.name), 'Bob Test')
  await userEvent.type(field(canvas, COPY.email), 'bob@example.com')
  await userEvent.selectOptions(subjectOf(canvas), 'bookings')
  await userEvent.type(field(canvas, COPY.orderNumber), 'PAD-10482')
  await userEvent.type(field(canvas, COPY.message), 'Can I bring a towel?')
}

const FILLED = { name: 'Bob Test', email: 'bob@example.com', subject: 'bookings', orderNumber: 'PAD-10482', message: 'Can I bring a towel?' }
const NOT_SENT = `Sorry, your message didn't send. Please try again, or email us at ${EMAIL}.`

/** The form as Figma draws it: `left` and `width` of its column, and the room under the info. */
const empty = (globals: typeof DESKTOP, left: number, width: number, foot: number): Story => ({
  globals,
  play: async ({ canvas, canvasElement }) => {
    const section = canvas.getByRole('region', { name: COPY.region })
    const form = canvasElement.querySelector('form') as HTMLElement
    const info = canvasElement.querySelector('[data-contact="info"]') as HTMLElement
    await fontsIn(form, info, sendOf(canvas).querySelector('span')!)
    // In Figma's order: Name, Email, Mobile number, Subject, Order number, Message.
    const places = [...form.querySelectorAll<HTMLElement>('input, select, textarea')]
    await expect(places.map((one) => one.getAttribute('placeholder') ?? one.getAttribute('aria-label'))).toEqual(['Name', 'Email', 'Mobile number (optional)', 'Subject', 'Order number (if about booking)', 'Message'])
    const phone = globals === MOBILE
    // Each 8px under the one before; the fields 42 high and the message 66 (on a phone a field's words are 16px: WQ252).
    const drawn = places.map((one) => box(one.tagName === 'SELECT' ? one.closest('[data-select]')! : one))
    for (const [index, one] of drawn.entries()) {
      await expect([near(one.left), near(one.width)]).toEqual([left, width])
      if (index > 0) await expect(tenth(one.top - drawn[index - 1]!.bottom)).toBe(8)
      if (!phone) await expect(Math.round(one.height)).toBe(index === 5 ? 66 : 42)
    }
    const press = box(sendOf(canvas))
    await expect([near(press.left), tenth(press.top - drawn[5]!.bottom), Math.round(press.height)]).toEqual([left, 8, 33])
    // 120px under it the email, the phone and the address, 24px apart, each a Link 14 (underlined, Text/Muted Primary).
    await expect([near(box(info).left), tenth(box(info).top - press.bottom), tenth(box(section).bottom - box(info).bottom)]).toEqual([left, 120, foot])
    const links = within(info).getAllByRole('link')
    await expect(links.map((link) => [link.textContent, link.getAttribute('href'), link.getAttribute('target')])).toEqual([
      [EMAIL, `mailto:${EMAIL}`, null],
      ['07484754422', 'tel:07484754422', null],
      ['The Paddock, Old Town, Hebden Bridge, HX7 8SW (opens in a new tab)', 'https://www.google.com/maps/search/?api=1&query=The%20Paddock', '_blank'],
    ])
    for (const link of links) await expect([getComputedStyle(link).fontSize, getComputedStyle(link).textDecorationLine, getComputedStyle(link).color]).toEqual(['14px', 'underline', painted(info, 'text-text-muted-primary', 'color')])
    await expect([tenth(box(links[1]!).top - box(links[0]!).bottom), tenth(box(links[2]!).top - box(links[1]!).bottom)]).toEqual([24, 24])
    // The arrow ends the address's last line, 4px after it.
    const arrow = box(info.querySelector('svg')!)
    await expect([near(arrow.width) > 0, tenth(arrow.bottom - box(links[2]!).bottom) <= 2]).toEqual([true, true])
    // Nothing is wrong, or said to be, until Send is pressed.
    await expect(canvasElement.querySelector('[data-field-error], [data-contact="failed"]')).toBeNull()
    if (phone) await expect(zoomedInto(canvasElement)).toEqual([])
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    await expect(sent).toEqual([])
  },
})

/** 1440 (1340:37535): nine of the 24 columns, from the thirteenth (724, 523 wide); 240px beneath. */
export const Empty: Story = empty(DESKTOP, 724, 523, 240)
export const EmptyDark: Story = { ...inDark(Empty), name: 'Empty (Dark)' }
/** 390 (1340:37538): all six columns (16, 358 wide); 160px beneath. */
export const EmptyPhone: Story = { ...empty(MOBILE, 16, 358, 160), name: 'Empty, phone' }

/** Send on an empty form: each of the four says what it needs, the first takes the focus, and each goes as it is put right. */
export const FieldErrors: Story = {
  name: 'Field errors',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(sendOf(canvas))
    const words = () => [...canvasElement.querySelectorAll('[data-field-error]')].map((one) => one.textContent)
    await waitFor(() => expect(words()).toEqual(['Please enter your name.', 'Please enter a valid email address.', 'Please choose a subject.', 'Please write a message.']))
    await waitFor(() => expect(field(canvas, COPY.name)).toHaveFocus())
    const wrong = [field(canvas, COPY.name), field(canvas, COPY.email), subjectOf(canvas), field(canvas, COPY.message)]
    for (const [index, one] of wrong.entries()) {
      await expect(one).toHaveAttribute('aria-invalid', 'true')
      await expect(one).toHaveAccessibleDescription(words()[index]!)
    }
    // Wayne (15 Dec): Subject looks wrong as the fields do: the same fill, the same words beneath.
    const row = subjectOf(canvas).parentElement as HTMLElement
    const red = painted(row, 'bg-surface-card-error')
    await waitFor(() => expect([getComputedStyle(row).backgroundColor, getComputedStyle(field(canvas, COPY.name)).backgroundColor]).toEqual([red, red]))
    for (const optional of [COPY.mobile, COPY.orderNumber]) await expect(field(canvas, optional)).toHaveAttribute('aria-invalid', 'false')
    await expect(sent).toEqual([])

    await userEvent.type(field(canvas, COPY.name), 'Bob Test')
    await expect(words()).toEqual(['Please enter a valid email address.', 'Please choose a subject.', 'Please write a message.'])
    await userEvent.type(field(canvas, COPY.email), 'bob')
    await expect(words()[0]).toBe('Please enter a valid email address.')
    await userEvent.type(field(canvas, COPY.email), '@example.com')
    await userEvent.selectOptions(subjectOf(canvas), 'events')
    await userEvent.type(field(canvas, COPY.message), 'Hello')
    await expect(words()).toEqual([])
    await expect(sent).toEqual([])
  },
}

/** The same, left as it is after Send: for the picture. */
export const FieldErrorsShown: Story = {
  name: 'Field errors, as they come',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(sendOf(canvas))
    await waitFor(() => expect(canvasElement.querySelectorAll('[data-field-error]')).toHaveLength(4))
    await waitFor(() => expect(field(canvas, COPY.name)).toHaveFocus())
  },
}
export const FieldErrorsPhone: Story = { ...FieldErrorsShown, name: 'Field errors, phone', globals: MOBILE }

/** On its way: the button shows its ring and keeps the focus, the fields are held, and a second press sends nothing. */
export const Sending: Story = {
  globals: DESKTOP,
  args: { answers: ['held'] },
  play: async ({ canvas, canvasElement }) => {
    await fill(canvas)
    // Sent from a field, with Enter.
    await userEvent.type(field(canvas, COPY.orderNumber), '{Enter}')
    const button = sendOf(canvas)
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
    await expect(button.querySelector('[data-spinner]')).not.toBeNull()
    await expect(button).toHaveFocus()
    await expect(canvasElement.querySelector('[data-contact="fields"]')).toHaveAttribute('inert')
    await expect(canvasElement.querySelector('[data-busy-note]')).toHaveTextContent(COPY.sending)
    await waitFor(() => expect(sent).toHaveLength(1))
    await userEvent.click(button)
    await expect(sent.map(([message]) => message)).toEqual([FILLED])
    // With the press's own key, and Turnstile's token.
    await expect([sent[0]![1].key.length >= 16, sent[0]![1].turnstile]).toEqual([true, 'a-token'])
  },
}
export const SendingPhone: Story = { ...Sending, name: 'Sending, phone', globals: MOBILE }

/**
 * It didn't go: the words over the button, read out, with the club's email; what was typed is kept. After no answer the same
 * message goes again under the same key (it may have been saved), after a refusal under a new one.
 */
export const NotSent: Story = {
  name: 'Form error',
  globals: DESKTOP,
  args: { answers: ['no_answer', 'refused', 'refused'] },
  play: async ({ canvas, canvasElement }) => {
    await fill(canvas)
    await userEvent.click(sendOf(canvas))
    const alert = canvas.getByRole('alert')
    await waitFor(() => expect(alert).toHaveTextContent(NOT_SENT))
    await expect(within(alert).getByRole('link', { name: EMAIL })).toHaveAttribute('href', `mailto:${EMAIL}`)
    await expect(box(alert).bottom).toBeLessThanOrEqual(box(sendOf(canvas)).top)
    await expect([field(canvas, COPY.name), field(canvas, COPY.message)].map((one) => (one as HTMLInputElement).value)).toEqual([FILLED.name, FILLED.message])
    await expect(subjectOf(canvas)).toHaveValue('bookings')
    await expect(canvasElement.querySelector('[data-contact="fields"]')).not.toHaveAttribute('inert')
    await userEvent.click(sendOf(canvas))
    await waitFor(() => expect(sent).toHaveLength(2))
    await waitFor(() => expect(alert).toHaveTextContent(NOT_SENT))
    await userEvent.click(sendOf(canvas))
    await waitFor(() => expect(sent).toHaveLength(3))
    const keys = sent.map(([, press]) => press.key)
    await expect([keys[1] === keys[0], keys[2] === keys[1]]).toEqual([true, false])
    await waitFor(() => expect(alert).toHaveTextContent(NOT_SENT))
  },
}
export const NotSentPhone: Story = { ...NotSent, name: 'Form error, phone', globals: MOBILE }

/** Turnstile's check didn't pass, so there is no token: nothing is sent, and the form says the same. */
export const TurnstileRefused: Story = {
  name: 'Form error, Turnstile’s check not passed',
  globals: DESKTOP,
  args: { token: null },
  play: async ({ canvas }) => {
    await fill(canvas)
    await userEvent.click(sendOf(canvas))
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(NOT_SENT))
    await expect(field(canvas, COPY.message)).toHaveValue(FILLED.message)
    await expect(sent).toEqual([])
  },
}

/** A message changed after no answer is another message: it has a key of its own. */
export const ChangedAfterNoAnswer: Story = {
  name: 'Form error, then changed and sent',
  globals: DESKTOP,
  args: { answers: ['no_answer', 'sent'] },
  play: async ({ canvas }) => {
    await fill(canvas)
    await userEvent.click(sendOf(canvas))
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(NOT_SENT))
    await userEvent.type(field(canvas, COPY.message), ' Thanks')
    await userEvent.click(sendOf(canvas))
    await canvas.findByRole('heading', { name: 'Thanks, Bob.' })
    await expect(sent[1]![0].message).toBe('Can I bring a towel? Thanks')
    await expect(sent[1]![1].key === sent[0]![1].key).toBe(false)
  },
}

/** Saved: the thanks in the form's place, with the focus; the info stays beneath it. */
export const SentStory: Story = {
  name: 'Sent',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await fill(canvas)
    await userEvent.click(sendOf(canvas))
    const thanks = await canvas.findByRole('heading', { name: 'Thanks, Bob.' })
    await waitFor(() => expect(thanks).toHaveFocus())
    await expect(getComputedStyle(thanks).scrollMarginTop).toBe('120px')
    const reply = "We've got your message and will reply to bob@example.com within two working days. If it's about a booking in the next 24 hours, please call us on 07484754422."
    await expect(thanks).toHaveAccessibleDescription(reply)
    await expect(canvasElement.querySelector('form')).toBeNull()
    const info = canvasElement.querySelector('[data-contact="info"]') as HTMLElement
    await expect(within(info).getAllByRole('link')).toHaveLength(3)
    const said = canvasElement.querySelector('[data-contact="sent"]') as HTMLElement
    await expect(within(said).getByRole('link', { name: '07484754422' })).toHaveAttribute('href', 'tel:07484754422')
    await fontsIn(thanks, info)
    await expect(tenth(box(info).top - box(said).bottom)).toBe(120)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const SentPhone: Story = { ...SentStory, name: 'Sent, phone', globals: MOBILE }

/** Opened from a link with a subject (/contact?subject=exclusive-hire): it is picked, and can be changed. */
export const SubjectFromALink: Story = {
  name: 'Subject from a link',
  globals: DESKTOP,
  parameters: at({ subject: 'exclusive-hire' }),
  play: async ({ canvas }) => {
    await waitFor(() => expect(subjectOf(canvas)).toHaveValue('exclusive-hire'))
    await expect(canvas.getByText('Exclusive hire', { selector: 'span' })).toBeVisible()
    await userEvent.selectOptions(subjectOf(canvas), 'other')
    await expect(subjectOf(canvas)).toHaveValue('other')
  },
}

/** A subject the form doesn't have picks nothing: the list is as it opens with no subject at all. */
export const UnknownSubject: Story = {
  name: 'Subject from a link, one the form does not have',
  globals: DESKTOP,
  parameters: at({ subject: 'refunds' }),
  play: async ({ canvas }) => {
    const select = subjectOf(canvas) as HTMLSelectElement
    await expect(select.value).toBe('')
    await expect([...select.options].map((option) => [option.label, option.disabled])).toEqual([['Subject', true], ...CONTACT_SUBJECTS.map(({ label }) => [label, false])])
  },
}

/** By the keyboard: every field in order, then Send, then the info's links; each with the site's ring. */
export const Keyboard: Story = {
  name: 'Keyboard focus',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const info = canvasElement.querySelector('[data-contact="info"]') as HTMLElement
    const stops = [
      field(canvas, COPY.name),
      field(canvas, COPY.email),
      field(canvas, COPY.mobile),
      subjectOf(canvas),
      field(canvas, COPY.orderNumber),
      field(canvas, COPY.message),
      sendOf(canvas),
      ...within(info).getAllByRole('link'),
    ]
    for (const stop of stops) {
      await userEvent.tab()
      await expect(stop).toHaveFocus()
      const ringed = stop.tagName === 'SELECT' ? stop.parentElement! : stop
      await expect([getComputedStyle(ringed).outlineStyle, getComputedStyle(ringed).outlineWidth]).toEqual(['solid', '2px'])
    }
    // Left on Subject, whose ring is round what is drawn, for the picture.
    subjectOf(canvas).focus()
  },
}
export const KeyboardPhone: Story = { ...Keyboard, name: 'Keyboard focus, phone', globals: MOBILE }
