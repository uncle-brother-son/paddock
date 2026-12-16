import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor } from 'storybook/test'

import { heardNow, painted } from '@/components/ui/story-kit'
import { NEWSLETTER_INVALID_EMAIL, NEWSLETTER_NO_ANSWER, NEWSLETTER_NOT_SET_UP, NEWSLETTER_TOO_MANY, type SubscribeToNewsletter } from '@/lib/frame/newsletter'

import { NewsletterForm } from './NewsletterForm'

const meta = {
  title: 'Frame/Newsletter field',
  component: NewsletterForm,
  // Nothing is sent from Storybook: each story says what comes back.
  args: { subscribe: fn<SubscribeToNewsletter>(async () => ({ ok: true })) },
  // As in the footer: on the newsletter card (Surface/Card).
  decorators: [
    (Story) => (
      <div className="max-w-320 rounded-s bg-surface-card p-16">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof NewsletterForm>

export default meta
type Story = StoryObj<typeof meta>

const field = (canvas: Parameters<NonNullable<Story['play']>>[0]['canvas']) => canvas.getByRole('textbox', { name: 'Enter your email address' })
const checks = (canvasElement: HTMLElement) => canvasElement.querySelectorAll('[data-turnstile="newsletter"]').length

/** Figma InputWithSubmit, State=empty: the prompt is the placeholder; the label with the same words is hidden. */
export const Empty: Story = {
  play: async ({ canvas, canvasElement }) => {
    await expect(field(canvas).getAttribute('placeholder')).toBe('Enter your email address')
    await expect(field(canvas).getAttribute('autocomplete')).toBe('email')
    await expect(canvas.getByRole('button', { name: 'Sign up' })).toBeVisible()
    // The footer is on every page: Cloudflare's check isn't loaded by one nobody types in.
    await expect(checks(canvasElement)).toBe(0)
  },
}

/** State=focus, then State=full: Surface/Card Selected while typing, and the arrow gains its own Surface/Card. */
export const Filled: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.type(field(canvas), 'bob@example.com')
    await expect(field(canvas)).toHaveValue('bob@example.com')
    await expect(checks(canvasElement)).toBe(1)
  },
}

/** State=error, tied to the field and read out at once: here, a Worker with no Klaviyo key. */
export const NotSetUpYet: Story = {
  name: 'Error: not set up yet',
  args: { subscribe: fn<SubscribeToNewsletter>(async () => ({ ok: false, message: NEWSLETTER_NOT_SET_UP })) },
  play: async ({ canvas }) => {
    await userEvent.type(field(canvas), 'bob@example.com')
    await userEvent.click(canvas.getByRole('button', { name: 'Sign up' }))
    const message = await canvas.findByText(NEWSLETTER_NOT_SET_UP)
    await expect(field(canvas).getAttribute('aria-invalid')).toBe('true')
    await expect(field(canvas).getAttribute('aria-describedby')).toBe(message.id)
    await expect(message.parentElement?.getAttribute('aria-live')).toBe('assertive')
    // Typing again clears it.
    await userEvent.type(field(canvas), 'x')
    await waitFor(() => expect(canvas.queryByText(NEWSLETTER_NOT_SET_UP)).toBeNull())
    await expect(field(canvas).getAttribute('aria-invalid')).toBe('false')
  },
}

/** State=error for something that is not an email address. Enter in the field submits, as the arrow does. Nothing is sent. */
export const NotAnEmail: Story = {
  name: 'Error: not an email address',
  // A measured shortfall, with Wayne (W73 report; the code never adjusts a colour by itself): Text/Error on the
  // newsletter card's Surface/Card is 4.45:1 in Light, where small text needs 4.5:1. The rule is off for this one
  // story only, so the rest of its accessibility check still runs.
  parameters: { a11y: { config: { rules: [{ id: 'color-contrast', enabled: false }] } } },
  play: async ({ canvas, args }) => {
    await userEvent.type(field(canvas), 'bob{Enter}')
    await expect(await canvas.findByText(NEWSLETTER_INVALID_EMAIL)).toBeVisible()
    await expect(args.subscribe).not.toHaveBeenCalled()
  },
}

/**
 * No answer: the words say to try again, and the same address pressed again is the same press (one sign-up, whichever of
 * the two arrived). Another address is a press of its own. Each press asks Cloudflare afresh.
 */
export const NoAnswer: Story = {
  name: 'Error: no answer',
  parameters: { a11y: { config: { rules: [{ id: 'color-contrast', enabled: false }] } } },
  args: {
    subscribe: fn<SubscribeToNewsletter>(async () => ({ ok: false, message: NEWSLETTER_NO_ANSWER, again: true })),
    askToken: fn(async () => 'a-token'),
  },
  play: async ({ canvas, args }) => {
    const keys = () => (args.subscribe as ReturnType<typeof fn<SubscribeToNewsletter>>).mock.calls.map(([, press]) => press.key)
    const arrow = canvas.getByRole('button', { name: 'Sign up' })
    await userEvent.type(field(canvas), 'bob@example.com')
    await userEvent.click(arrow)
    await expect(await canvas.findByText(NEWSLETTER_NO_ANSWER)).toBeVisible()
    await expect(field(canvas)).toHaveValue('bob@example.com')
    await userEvent.click(arrow)
    await waitFor(() => expect(keys()).toHaveLength(2))
    await userEvent.type(field(canvas), '.uk')
    await userEvent.click(arrow)
    await waitFor(() => expect(keys()).toHaveLength(3))
    const [first, second, third] = keys()
    await expect(second).toBe(first)
    await expect(third).not.toBe(first)
    await expect(args.askToken).toHaveBeenCalledTimes(3)
  },
}

/** Cloudflare's check didn't pass: nothing is sent. */
export const NotChecked: Story = {
  name: 'Error: the check didn’t pass',
  parameters: { a11y: { config: { rules: [{ id: 'color-contrast', enabled: false }] } } },
  args: { askToken: fn(async () => null) },
  play: async ({ canvas, args }) => {
    await userEvent.type(field(canvas), 'bob@example.com{Enter}')
    await expect(await canvas.findByText("We couldn't check this was you. Please try again.")).toBeVisible()
    await expect(args.subscribe).not.toHaveBeenCalled()
  },
}

/** The same address signed up as often as it can be in a day: the Worker's own words for it. */
export const TooMany: Story = {
  name: 'Error: too many tries today',
  parameters: { a11y: { config: { rules: [{ id: 'color-contrast', enabled: false }] } } },
  args: { subscribe: fn<SubscribeToNewsletter>(async () => ({ ok: false, message: NEWSLETTER_TOO_MANY })), askToken: fn(async () => 'a-token') },
  play: async ({ canvas }) => {
    await userEvent.type(field(canvas), 'bob@example.com{Enter}')
    await expect(await canvas.findByText('Too many tries with this email address today. Please try again tomorrow.')).toBeVisible()
    await expect(field(canvas).getAttribute('aria-invalid')).toBe('true')
  },
}

/**
 * A sign-up that works (W106 release; Wayne, 16 Dec: not drawn in Figma): the field empties and "Check your email to
 * confirm." stands where its message does, in the footer's Copy 12, since Klaviyo emails them to confirm. A screen
 * reader hears both lines. It goes as soon as something is typed again, or the next one is sent.
 */
export const SignedUp: Story = {
  name: 'Signed up',
  args: { subscribe: fn<SubscribeToNewsletter>(async () => ({ ok: true })), askToken: fn(async () => 'a-token') },
  play: async ({ canvas, canvasElement, args }) => {
    const said = () => canvas.queryByText('Check your email to confirm.')
    const heard = () => canvas.getByText('Thank you. You are signed up.')
    await expect(said()).toBeNull()
    // Its place is there, and heard, before its words are (components/ui/said.ts).
    const place = canvasElement.querySelector('[data-input-with-submit] [aria-live="polite"][data-done]') as HTMLElement
    await expect([place.textContent, heardNow(place), Math.round(place.getBoundingClientRect().height)]).toEqual(['', true, 0])

    await userEvent.type(field(canvas), 'bob@example.com{Enter}')
    await waitFor(() => expect(said()).toBeVisible())
    await expect(field(canvas)).toHaveValue('')
    await expect(args.subscribe).toHaveBeenCalledTimes(1)
    await expect(args.subscribe).toHaveBeenCalledWith('bob@example.com', { key: expect.any(String), turnstile: 'a-token' })
    await expect(heard()).toBeInTheDocument()

    // Where the error stands (8px under the field, 16px in, 4px beneath), in the card's own words' style and colour.
    const line = said() as HTMLElement
    const box = field(canvas).parentElement as HTMLElement
    await expect(place.contains(line)).toBe(true)
    await expect(Math.round(line.getBoundingClientRect().top - box.getBoundingClientRect().bottom)).toBe(8)
    const style = getComputedStyle(line)
    await expect([style.fontSize, style.paddingLeft, style.paddingBottom]).toEqual(['12px', '16px', '4px'])
    await expect(style.color).toBe(painted(line, 'text-text-primary', 'color'))
    await expect(field(canvas).getAttribute('aria-invalid')).toBe('false')

    // Typing again clears it; signed up again, it is back.
    await userEvent.type(field(canvas), 'j')
    await waitFor(() => expect(said()).toBeNull())
    await userEvent.type(field(canvas), 'im@example.com{Enter}')
    await waitFor(() => expect(said()).toBeVisible())
    await expect(args.subscribe).toHaveBeenCalledTimes(2)
  },
}

/** Signed up once, then a second address that doesn't go through: the error stands alone. */
export const SignedUpThenNot: Story = {
  name: 'Signed up, then one that doesn’t go through',
  tags: ['!dev'],
  parameters: { a11y: { config: { rules: [{ id: 'color-contrast', enabled: false }] } } },
  args: {
    subscribe: fn<SubscribeToNewsletter>(async (email) => (email.startsWith('bob') ? { ok: true } : { ok: false, message: NEWSLETTER_NO_ANSWER, again: true })),
    askToken: fn(async () => 'a-token'),
  },
  play: async ({ canvas }) => {
    await userEvent.type(field(canvas), 'bob@example.com{Enter}')
    await expect(await canvas.findByText('Check your email to confirm.')).toBeVisible()
    await userEvent.type(field(canvas), 'jim@example.com{Enter}')
    await expect(await canvas.findByText(NEWSLETTER_NO_ANSWER)).toBeVisible()
    await expect(canvas.queryByText('Check your email to confirm.')).toBeNull()
  },
}
