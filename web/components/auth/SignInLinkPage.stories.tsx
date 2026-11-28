import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor } from 'storybook/test'

import { DURATION_SPIN, EASE_STEADY_CSS } from '@/lib/motion/tokens'
import { LINK_COPY as COPY } from '@/lib/sign-in/words'

import { SignInLinkPage } from './SignInLinkPage'

/** What the page uses the link up with (app/auth/confirm/actions.ts). */
type Confirm = (tokenHash: string) => Promise<'signed_in' | 'expired' | 'fault'>

// Brief W85: the email link page (/auth/confirm; backend log 27), its two drawn states and the one before the button is
// pressed (the expired page's layout, Wayne 30 Nov). Nothing is used up until Sign in is pressed.

const meta = {
  title: 'Auth/Sign-in link page',
  component: SignInLinkPage,
  parameters: { layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { tokenHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', next: 'https://paddock.example/shop/hoodie', confirm: fn<Confirm>(async () => 'expired') },
} satisfies Meta<typeof SignInLinkPage>

export default meta
type Story = StoryObj<typeof meta>

const DESKTOP = { viewport: { value: 'desktop', isRotated: false } }
const MOBILE = { viewport: { value: 'mobile', isRotated: false } }

/** Not drawn: SIGN IN, the heading, a line and the Sign in button. Opening the page uses nothing up. */
export const Ready: Story = {
  name: 'Before Sign in is pressed',
  globals: DESKTOP,
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole('heading', { level: 1, name: COPY.readyTitle })).toBeVisible()
    await expect(args.confirm).not.toHaveBeenCalled()
    // Pressed: the link is used up on the server; this one is used already, so the page says so.
    await userEvent.click(canvas.getByRole('button', { name: COPY.signIn }))
    await expect(args.confirm).toHaveBeenCalledWith('a1b2c3d4e5f60718293a4b5c6d7e8f90')
    await waitFor(() => expect(canvas.getByRole('heading', { level: 1, name: COPY.expiredTitle })).toBeVisible())
  },
}

export const ReadyMobile: Story = { ...Ready, name: 'Before Sign in is pressed, on a phone', globals: MOBILE, play: undefined }

/**
 * WQ109: Loading. Sign in pressed, the link on its way to the server: the loading ring in place of the label, the
 * button keeping its size, aria-busy, and a second press sends nothing more. A screen reader hears "Signing in".
 */
export const SignInLoading: Story = {
  name: 'Sign in pressed, Loading',
  globals: DESKTOP,
  // An answer that never comes, so the ring stays.
  args: { confirm: fn<Confirm>(() => new Promise(() => {})) },
  play: async ({ canvas, canvasElement, args }) => {
    const button = canvas.getByRole('button', { name: COPY.signIn })
    const before = button.getBoundingClientRect()
    await userEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
    const ring = button.querySelector('[data-spinner]') as SVGElement
    const style = getComputedStyle(ring)
    await expect([Math.round(ring.getBoundingClientRect().width), style.animationName, style.animationDuration, style.animationTimingFunction]).toEqual([14, 'spinner-turn', `${DURATION_SPIN}s`, EASE_STEADY_CSS])
    await expect(style.color).toBe(getComputedStyle(button).color)
    const after = button.getBoundingClientRect()
    await expect([after.width, after.height]).toEqual([before.width, before.height])
    await expect(canvasElement.querySelector('[data-busy-note]')?.textContent).toBe(COPY.signingIn)
    await userEvent.click(button)
    await expect(args.confirm).toHaveBeenCalledTimes(1)
  },
}

export const SignInLoadingMobile: Story = {
  name: 'Sign in pressed, Loading, on a phone',
  globals: MOBILE,
  args: { initialPressed: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: COPY.signIn })).toHaveAttribute('aria-busy', 'true')
  },
}

/** Figma "Sign in link — Signing in" (1180:24731): the generic loading screen, the Fence in the middle. */
export const SigningIn: Story = {
  name: 'Signing in',
  globals: DESKTOP,
  args: { initialState: 'signing_in' },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent(COPY.signingIn)
    const fence = canvasElement.querySelector('[data-sign-in-link="signing-in"] svg') as SVGElement
    const placed = fence.getBoundingClientRect()
    await expect(Math.abs(Math.round(placed.left + placed.width / 2 - window.innerWidth / 2))).toBeLessThanOrEqual(1)
  },
}

export const SigningInMobile: Story = { ...SigningIn, name: 'Signing in, on a phone', globals: MOBILE, play: undefined }

/** Figma "Sign in link — Link expired or used" (1180:24831): with "Send a new link", which opens the sign-in popup. */
export const Expired: Story = {
  name: 'Link expired or used',
  globals: DESKTOP,
  args: { initialState: 'expired' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(COPY.eyebrow)).toBeVisible()
    await expect(canvas.getByRole('heading', { level: 1, name: COPY.expiredTitle })).toBeVisible()
    await expect(canvas.getByText(COPY.expiredText)).toBeVisible()
    await expect(canvas.getByRole('button', { name: COPY.sendNewLink })).toBeVisible()
  },
}

export const ExpiredMobile: Story = { ...Expired, name: 'Link expired or used, on a phone', globals: MOBILE, play: undefined }

/** An address with no token at all is a link that can't be used. */
export const NoToken: Story = {
  name: 'No token in the address',
  globals: MOBILE,
  args: { tokenHash: null },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('heading', { level: 1, name: COPY.expiredTitle })).toBeVisible()
  },
}
