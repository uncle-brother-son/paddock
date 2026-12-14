import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'

import { REMINDERS_STOP_COPY as COPY, type RemindersStopped } from '@/lib/reminders/stop'

import { StopRemindersPage } from './StopRemindersPage'

// Brief W92p (WQ261): a guest's "Don't send me reminders" page, in its states. Figma draws none: built from the guest
// waiver's "Link no longer valid" (02 Designs - Stage 1, 989:6191 / 1031:11942), so these are for Wayne's eye. The
// Worker's route is each story's own stand-in, which notes the links it was sent.

/** A link in the shape the email gives (server/http/link-token.ts), made up. */
const LINK = `guest.2f6c1e0a-7b3d-4c5e-9f10-a1b2c3d4e5f6.v1.1893456000.${'made-up_for-stories-'.padEnd(43, '0')}`

let sent: string[] = []
/** The route's stand-in: one answer for each press, the last again once they run out; `held`: no answer yet. */
function route(answers: readonly (RemindersStopped | 'held')[]) {
  return async (link: string): Promise<RemindersStopped> => {
    sent.push(link)
    const answer = answers[Math.min(sent.length - 1, answers.length - 1)] ?? { kind: 'fault' }
    return answer === 'held' ? new Promise<RemindersStopped>(() => {}) : answer
  }
}

type Frame = { answers?: readonly (RemindersStopped | 'held')[]; link?: string | null }
function Page({ answers = [{ kind: 'answer', state: 'stopped' }], link = LINK }: Frame) {
  return <StopRemindersPage stop={route(answers)} link={() => link} />
}

const meta = {
  title: 'Reminders/Stop reminders page',
  component: Page,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true, navigation: { pathname: '/reminders/stop' } } },
  globals: { theme: 'dark' },
  beforeEach: () => {
    sent = []
  },
} satisfies Meta<typeof Page>

export default meta
type Story = StoryObj<typeof meta>

const DESKTOP = { viewport: { value: 'desktop', isRotated: false }, theme: 'dark' }
const PHONE = { viewport: { value: 'mobile', isRotated: false }, theme: 'dark' }

export const Ask: Story = {
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 1, name: COPY.ask })
    await expect(canvas.getByText(COPY.askBody)).toBeVisible()
    await expect(canvas.getByRole('button', { name: COPY.stop })).toBeVisible()
    await expect(canvas.getByText('Need help?')).toBeVisible()
    // Opening the page stops nothing: the Worker is asked only by the press.
    await expect(sent).toEqual([])
  },
}

export const AskPhone: Story = { ...Ask, globals: PHONE }

export const Stopped: Story = {
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: COPY.stop }))
    await canvas.findByRole('heading', { level: 1, name: COPY.stopped })
    await expect(canvas.getByText(COPY.stoppedBody)).toBeVisible()
    await expect(canvas.queryByRole('button', { name: COPY.stop })).toBeNull()
    await expect(canvas.getByRole('link', { name: 'Visit The Paddock' })).toBeVisible()
    await expect(sent).toEqual([LINK])
  },
}

export const StoppedPhone: Story = { ...Stopped, globals: PHONE }

export const Stopping: Story = {
  globals: DESKTOP,
  args: { answers: ['held'] },
  play: async ({ canvas }) => {
    const press = await canvas.findByRole('button', { name: COPY.stop })
    await userEvent.click(press)
    await expect(await canvas.findByText(COPY.stopping)).toBeInTheDocument()
    // A second press while the first has no answer sends nothing more.
    await userEvent.click(press)
    await expect(sent).toEqual([LINK])
  },
}

export const NoAnswerThenStopped: Story = {
  globals: DESKTOP,
  args: { answers: [{ kind: 'fault' }, { kind: 'answer', state: 'stopped' }] },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: COPY.stop }))
    await expect(await canvas.findByText(COPY.fault)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: COPY.stop }))
    await canvas.findByRole('heading', { level: 1, name: COPY.stopped })
    // The same link both times.
    await expect(sent).toEqual([LINK, LINK])
  },
}

export const NoLongerValid: Story = {
  globals: DESKTOP,
  args: { answers: [{ kind: 'answer', state: 'no_longer_valid' }] },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: COPY.stop }))
    await canvas.findByRole('heading', { level: 1, name: COPY.noLongerValid })
    await expect(canvas.getByText(COPY.noLongerValidBody)).toBeVisible()
  },
}

export const NoLink: Story = {
  globals: DESKTOP,
  args: { link: null },
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { level: 1, name: COPY.noLongerValid })
    await waitFor(() => expect(sent).toEqual([]))
  },
}

export const NoLinkPhone: Story = { ...NoLink, globals: PHONE }

export const Off: Story = {
  globals: DESKTOP,
  args: { answers: [{ kind: 'answer', state: 'off' }] },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: COPY.stop }))
    await expect(await canvas.findByText(COPY.off)).toBeVisible()
  },
}
