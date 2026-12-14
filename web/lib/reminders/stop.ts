import { reminderStopOutputSchema, type ReminderStopOutput } from '@/contracts/reminders'

// Brief W92p (WQ261): the guest's "Don't send me reminders" page (components/reminders/StopRemindersPage.tsx) and its one
// press. The link goes only in this request's body (lib/confirmation/link.ts says why).

/** The Worker's route (app/api/v1/shop/reminders/stop/route.ts). */
export const REMINDERS_STOP_ADDRESS = '/api/v1/shop/reminders/stop'

/** What the press came to: the Worker's answer, or none the page can read (which says nothing of whether it was written). */
export type RemindersStopped = { kind: 'answer'; state: ReminderStopOutput['state'] } | { kind: 'fault' }
export type StopReminders = (link: string) => Promise<RemindersStopped>

export const stopReminders: StopReminders = async (link) => {
  try {
    const response = await fetch(REMINDERS_STOP_ADDRESS, { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link }) })
    const body: unknown = await response.json().catch(() => null)
    if (typeof body !== 'object' || body === null || (body as { ok?: unknown }).ok !== true) return { kind: 'fault' }
    const answer = reminderStopOutputSchema.safeParse((body as { data?: unknown }).data)
    return answer.success ? { kind: 'answer', state: answer.data.state } : { kind: 'fault' }
  } catch {
    return { kind: 'fault' }
  }
}

/** None is drawn in Figma: every word here is a draft for Wayne (the W92p report, "Needs Wayne's eye"). */
export const REMINDERS_STOP_COPY = {
  pageTitle: 'Booking reminders',
  eyebrow: 'Booking reminders',
  ask: 'Stop booking reminders?',
  askBody: 'We send a reminder the day before a booking you’re on. Press below and we won’t send them to this email address again. Your other booking emails aren’t affected.',
  stop: 'Don’t send me reminders',
  stopping: 'Stopping your reminders…',
  stopped: 'Reminders stopped.',
  stoppedBody: 'We won’t send booking reminders to this email address again.',
  noLongerValid: 'This link is no longer valid.',
  noLongerValidBody: 'This link has ended or doesn’t open anything. If you still get reminders you don’t want, contact us and we’ll stop them.',
  off: 'Booking reminders aren’t being sent just now, so there’s nothing to stop.',
  fault: 'We couldn’t stop your reminders just now. Please try again.',
} as const
