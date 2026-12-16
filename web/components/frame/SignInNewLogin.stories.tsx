import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'

import { AccountShell } from '@/components/account/AccountShell'
import { heardByMeta, heardNames, listenToAnalytics } from '@/components/analytics/story-ear'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import { signIn } from '@/lib/frame/sign-in'
import { CREATE_ADDRESS } from '@/lib/sign-in/account'
import { SIGN_IN_COPY } from '@/lib/sign-in/words'

import { SignInHost, type SignInCalls } from './SignInHost'
import { useAccount } from './useAccount'

// Brief W92z2 (the W92z audit's M-popup): a NEW login (an email with no customer yet) is shown Create your account, and
// stays on it. Live, 11 Dec: after a right code on an /account page the popup went back to the email step, empty. The
// frame's listener asked who is signed in of a note (`stateRef`) that was brought up to date only after the page had been
// drawn again, and a page's own effect runs before the frame's: the page asked for the sign-in first, and was read the
// answer from before the code. The frame now notes who is signed in as it learns it (SignInHost's `check` and `logOut`).
//
// The audit's browser test, kept (briefs/W92z-logs/popup/popup-bounce.test.tsx): the real SignInHost and the real
// AccountShell, with the frame's calls stood in for (SignInHost's `calls`): Supabase's sign-in and the Worker's who am I
// and link. A new login: who am I says the login has no customer, link says its details are still needed.

const NEW_EMAIL = 'new@example.com'

/** How long who am I and link each take to answer here, in thousandths of a second. */
const ANSWER_AFTER = 40
/** Long after every answer, and every look they set off. */
const SETTLED = 800

const fake = {
  signedIn: false,
  /** Supabase's word to the frame that this browser signed in or out (the frame's own listener, once it is drawn). */
  changed: null as (() => void) | null,
  /** The next link asked takes this long instead, once. */
  firstLinkAfter: null as number | null,
}

const after = (time: number) => new Promise<void>((done) => window.setTimeout(done, time))

const CALLS: SignInCalls = {
  login: async () => (fake.signedIn ? { token: 'story-login', email: NEW_EMAIL } : null),
  me: async () => {
    await after(ANSWER_AFTER)
    return { kind: 'not_linked' }
  },
  link: async () => {
    const time = fake.firstLinkAfter ?? ANSWER_AFTER
    fake.firstLinkAfter = null
    await after(time)
    return { kind: 'ok', answer: { status: 'needs_details' } }
  },
  signOut: async () => {
    fake.signedIn = false
  },
  // As the real one (lib/sign-in/supabase.ts): once at first, then at each sign-in, each on the next task.
  watch: (changed) => {
    fake.changed = () => window.setTimeout(changed, 0)
    const first = window.setTimeout(changed, 0)
    return () => {
      window.clearTimeout(first)
      fake.changed = null
    }
  },
  sendCode: async () => 'sent',
  // Supabase tells its listeners of the sign-in as it saves the session, before the check's own answer.
  verifyCode: async () => {
    fake.signedIn = true
    fake.changed?.()
    return 'signed_in'
  },
}

const modal = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-sign-in="modal"]')
const stepNow = (): string | null => modal()?.getAttribute('data-step') ?? null
/** The address in the popup: the one typed on the email step, the login's on Create your account. */
const emailShown = (): string | null => document.querySelector<HTMLInputElement>('[data-sign-in="modal"] input[type="email"]')?.value ?? null
const whoNow = (): string | undefined => document.querySelector<HTMLElement>('[data-sign-in="layer"]')?.dataset.account

/** Every step the popup has shown since the story began, in order. */
const steps: string[] = []

/** The header's Account, over another page: sign-in, then on to /account. */
function AccountControl() {
  return (
    <button type="button" onClick={() => signIn({ next: '/account' })}>
      Account
    </button>
  )
}

/** An /account page, as app/account/layout.tsx draws it. */
function AccountPage() {
  return (
    <AccountShell>
      <p>The dashboard</p>
    </AccountShell>
  )
}

/** The checkout's own code box: components/checkout/Checkout.tsx's lines after a right code (`onCode`), as they are. */
function CheckoutCodeLines() {
  const account = useAccount()
  const afterRightCode = async () => {
    // `auth` here is the frame's stand-in for Supabase.
    const result = await CALLS.verifyCode(NEW_EMAIL, '123456')
    if (result === 'signed_in') {
      const now = await account.check()
      // A login with no customer yet (a new email that asked for the code from Log in): Create your account, the popup's.
      if (now.status === 'needs_details') window.setTimeout(() => signIn({}), 0)
    }
  }
  return (
    <button type="button" onClick={() => void afterRightCode()}>
      Right code
    </button>
  )
}

/** Log out, and Log in pressed at once after it. */
function LogOutThenLogIn() {
  const account = useAccount()
  const press = async () => {
    await account.logOut()
    signIn({})
  }
  return (
    <button type="button" onClick={() => void press()}>
      Log out, then log in
    </button>
  )
}

const meta = {
  title: 'Frame/Sign-in popup, a new login',
  component: SignInHost,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true, navigation: { pathname: '/' } } },
  args: { calls: CALLS, children: <AccountControl /> },
  decorators: [
    (Story) => (
      <main className="flex min-h-dvh flex-col">
        <OverlayTexture />
        <Story />
      </main>
    ),
  ],
  globals: { viewport: { value: 'desktop', isRotated: false } },
  beforeEach: () => {
    fake.signedIn = false
    fake.changed = null
    fake.firstLinkAfter = null
    steps.length = 0
    const note = () => {
      const now = stepNow()
      if (now && steps[steps.length - 1] !== now) steps.push(now)
    }
    const watcher = new MutationObserver(note)
    watcher.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-step'] })
    return () => watcher.disconnect()
  },
} satisfies Meta<typeof SignInHost>

export default meta
type Story = StoryObj<typeof meta>

const pressed = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === name)
  if (!found) throw new Error(`No "${name}" button`)
  return found
}

/** Types the email and sends the code, then types the six digits. */
async function signInWithACode() {
  await waitFor(() => expect(stepNow()).toBe('email'), { timeout: 3000 })
  const email = document.querySelector<HTMLInputElement>('[data-sign-in="modal"] input[type="email"]')
  if (!email) throw new Error('No email field')
  await userEvent.type(email, NEW_EMAIL)
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(stepNow()).toBe('code'), { timeout: 3000 })
  const first = document.querySelector<HTMLInputElement>('[data-code-input] input')
  if (!first) throw new Error('No code field')
  await userEvent.click(first)
  await userEvent.keyboard('123456')
}

/** Create your account, with the login's address, and no other step on the way there but these. */
async function expectCreateAfter(...before: string[]) {
  await after(SETTLED)
  await expect(steps).toEqual([...before, 'create'])
  await expect([stepNow(), emailShown(), whoNow()]).toEqual(['create', NEW_EMAIL, 'needs_details'])
}

/** The header's Account, over another page (no page of its own asks for a sign-in): the email, the code, Create your account. */
export const FromTheHeader: Story = {
  name: 'From the header’s Account: the code, then Create your account',
  play: async () => {
    await waitFor(() => expect(whoNow()).toBe('signed_out'))
    await userEvent.click(pressed('Account'))
    await signInWithACode()
    await expectCreateAfter('email', 'code')
  },
}

/**
 * An /account page asked for while signed out opens the popup itself, and asks again when who is signed in changes: after
 * the right code it is Create your account, and it stays (live, 11 Dec: it went back to the email step, empty).
 */
export const OnAnAccountPage: Story = {
  name: 'On an /account page: after the right code, Create your account, and it stays',
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/account' } } },
  args: { children: <AccountPage /> },
  play: async () => {
    await signInWithACode()
    await expectCreateAfter('email', 'code')
  },
}

/** The same, when the frame's own look answers first and the popup's link after it: never back to the email step on the way. */
export const OnAnAccountPageTheOtherOrder: Story = {
  name: 'On an /account page, the frame’s look answering before the popup’s own link',
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/account' } } },
  args: { children: <AccountPage /> },
  play: async () => {
    await waitFor(() => expect(stepNow()).toBe('email'), { timeout: 3000 })
    // The popup's own link (after the code) is the first link asked once signed in: the slow one.
    fake.firstLinkAfter = 300
    await signInWithACode()
    await expectCreateAfter('email', 'code')
  },
}

/** The checkout's own code box, a new login: the popup it opens is Create your account, with the login's address. */
export const FromTheCheckout: Story = {
  name: 'From the checkout’s code box: the popup opens on Create your account',
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/checkout' } } },
  args: { children: <CheckoutCodeLines /> },
  play: async () => {
    await waitFor(() => expect(whoNow()).toBe('signed_out'))
    await userEvent.click(pressed('Right code'))
    await expectCreateAfter()
  },
}

/** An /account page opened by a login that never finished Create your account: that is what it is shown, not the email step. */
export const AnUnfinishedLogin: Story = {
  name: 'An /account page opened by a login still to finish: Create your account',
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/account' } } },
  args: { children: <AccountPage /> },
  beforeEach: () => {
    fake.signedIn = true
  },
  play: async () => {
    await expectCreateAfter()
  },
}

/**
 * W109: the account made here is told to Google Analytics and the Meta Pixel (CompleteRegistration), once each, and only
 * when it was made: not by a press the Worker refuses. Nothing typed goes anywhere but to the Worker.
 */
export const TheAccountMade: Story = {
  name: 'W109: the account made, sent once to each service',
  args: { children: <AccountPage /> },
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/account' } } },
  beforeEach: () => {
    fake.signedIn = true
    const stop = listenToAnalytics(true, true)
    const real = window.fetch
    const answers = [
      { status: 422, body: { ok: false, error: { code: 'VALIDATION', field: 'firstName', message: 'Please enter your first name.' } } },
      { status: 200, body: { ok: true, data: { status: 'linked', customer: { firstName: 'Bob' } } } },
    ]
    window.fetch = async (...asked) => {
      if (asked[0] !== CREATE_ADDRESS) return real(...asked)
      const answer = answers.shift()
      return new Response(JSON.stringify(answer?.body ?? {}), { status: answer?.status ?? 500 })
    }
    return () => {
      window.fetch = real
      stop()
    }
  },
  play: async ({ canvas }) => {
    await expectCreateAfter()
    await userEvent.type(canvas.getByRole('textbox', { name: SIGN_IN_COPY.lastName }), 'Test')
    await userEvent.click(canvas.getByRole('button', { name: SIGN_IN_COPY.create }))
    await canvas.findByText('Please enter your first name.')
    await expect(heardByMeta()).toEqual([])
    await expect(heardNames()).toEqual([])
    await userEvent.type(canvas.getByRole('textbox', { name: SIGN_IN_COPY.firstName }), 'Bob')
    await userEvent.click(canvas.getByRole('button', { name: SIGN_IN_COPY.create }))
    await waitFor(() => expect(heardByMeta()).toEqual([{ name: 'CompleteRegistration', params: {} }]), { timeout: 3000 })
    await expect(heardNames()).toEqual(['account_created'])
  },
}

/** Log out, then a sign-in asked for at once: the frame already knows no one is signed in, so it is the email step, empty. */
export const AfterLogOut: Story = {
  name: 'Log out, then Log in at once: the email step, not the login that has gone',
  args: { children: <LogOutThenLogIn /> },
  beforeEach: () => {
    fake.signedIn = true
  },
  play: async () => {
    await waitFor(() => expect(whoNow()).toBe('needs_details'))
    await expect(steps).toEqual([])
    await userEvent.click(pressed('Log out, then log in'))
    await after(SETTLED)
    await expect(steps).toEqual(['email'])
    await expect([stepNow(), emailShown(), whoNow()]).toEqual(['email', '', 'signed_out'])
  },
}
