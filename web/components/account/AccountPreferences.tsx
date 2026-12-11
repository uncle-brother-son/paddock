'use client'

import { useState, type FormEvent } from 'react'

import { ToastHost, useToast, type ToastMessage } from '@/components/components/feedback/Toast'
import { useAccount } from '@/components/frame/useAccount'
import { Button, SecondaryButton } from '@/components/ui/buttons/Button'
import { Checkbox } from '@/components/ui/form-controls/Checkbox'
import { BusyNote } from '@/components/ui/Spinner'
import type { AccountExportState } from '@/contracts/account-close'
import type { CustomerPreferences } from '@/contracts/customer-account'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { dataCopyNote } from '@/lib/account/close'
import { preferencesInputOf, type PreferencesForm } from '@/lib/account/details'
import { CLOSE_ADDRESS, SECTION_PAGES } from '@/lib/account/sections'
import { ACCOUNT_CLOSE_COPY, ACCOUNT_DETAILS_COPY as COPY } from '@/lib/account/words'
import { ACCOUNT_WRITES, asRead, type AccountWrites } from '@/lib/account/writes'

import { Fault, Loading, SecondaryLink } from './account-parts'
import { failedToast, useAccountPress } from './useAccountPress'
import { useAccountRead } from './useAccountRead'

type Token = (() => Promise<string | null>) | undefined
/** The page's one toast: a section shows its message in it. */
type Show = (message: ToastMessage) => void

/**
 * The switches and Save preferences (Figma Preferences 1062:8110, on a phone 1086:13060), a column 32px apart:
 * - Marketing Preferences: its title in Label 12; 16px under it a card (Surface/Card, 4px corners, 16px all round) of
 *   Checkboxes 16px apart: "Email me news, events and offers", "Text me news, events and offers", and "Send me a
 *   birthday treat" only for a customer whose date of birth is kept (G16); 16px under it "You can change these at any
 *   time. We never share your details." in Copy 12 Text/Muted Primary;
 * - Booking reminders: its title, 16px on "Email me a reminder the day before my booking" (Checkbox, Wrapped=yes);
 * - Save preferences (Button Type=primary).
 * A switch changes nothing until Save preferences is pressed. The save sends what the page showed with the switches
 * (W92e2: `seen`), so only the ones changed here are written. A refusal comes in a toast, in the Worker's words, and the
 * switches go back to what is saved (W92e2: nothing was); with no answer they stay as set, to be pressed again.
 */
function PreferencesSection({ start, token, writes, show }: { start: CustomerPreferences; token: Token; writes: AccountWrites; show: Show }) {
  /** The switches as the Worker last gave them: the read, then each save's answer. */
  const [saved, setSaved] = useState<CustomerPreferences>(start)
  const [form, setForm] = useState<PreferencesForm>(start)
  const press = useAccountPress(token)
  const change = (part: Partial<PreferencesForm>) => setForm((now) => ({ ...now, ...part }))

  const save = async (event: FormEvent) => {
    event.preventDefault()
    const input = preferencesInputOf(form, saved)
    const result = await press.send('preferences', input, (login, key) => writes.preferences(login, key, input))
    if (result === null) return
    if (result.kind === 'done') {
      setSaved(result.answer)
      setForm(result.answer)
      show({ tone: 'success', words: COPY.preferencesSaved })
      return
    }
    if (result.kind === 'refused') setForm(saved)
    show(failedToast(result, COPY.couldNotSave))
  }

  return (
    <form data-account-form="preferences" noValidate onSubmit={(event) => void save(event)} className="flex w-full flex-col items-start gap-32">
      <section aria-labelledby="account-marketing" className="flex w-full flex-col gap-16">
        <h2 id="account-marketing" className="text-label-12 text-text-primary">
          {COPY.marketingPreferences}
        </h2>
        <div data-preferences-card="" className="flex flex-col gap-16 rounded-s bg-surface-card p-16">
          <Checkbox checked={form.emailNews} onChange={(emailNews) => change({ emailNews })}>
            {COPY.emailNews}
          </Checkbox>
          <Checkbox checked={form.textMessages} onChange={(textMessages) => change({ textMessages })}>
            {COPY.textNews}
          </Checkbox>
          {form.birthdayTreat !== null ? (
            <Checkbox checked={form.birthdayTreat} onChange={(birthdayTreat) => change({ birthdayTreat })}>
              {COPY.birthdayTreat}
            </Checkbox>
          ) : null}
        </div>
        <p className="text-copy-12 text-text-muted-primary">{COPY.changeAnyTime}</p>
      </section>
      <section aria-labelledby="account-reminders" className="flex w-full flex-col gap-16">
        <h2 id="account-reminders" className="text-label-12 text-text-primary">
          {COPY.bookingReminders}
        </h2>
        <Checkbox wrapped checked={form.bookingReminders} onChange={(bookingReminders) => change({ bookingReminders })}>
          {COPY.reminderTheDayBefore}
        </Checkbox>
      </section>
      <Button type="submit" loading={press.busy === 'preferences'} ring>
        {COPY.savePreferences}
      </Button>
    </form>
  )
}

/**
 * Your data (W92o; Figma 1062:8200, on a phone 1086:13446): its title in Label 12; 16px under it what the two presses do,
 * in Copy 12; 16px under that Download my data and Close my account (Button Type=secondary, Big=No), 8px apart.
 *
 * Download my data asks the Worker for a copy of everything the club holds about them, emailed to the account's address
 * within minutes (WQ244): a press with its key and nothing in its body. Close my account goes to its own page. Figma
 * draws the button only (G3). Not drawn: "We'll email a copy ..." in the page's toast once asked for; under the buttons,
 * 16px down in Copy 12 Text/Muted Primary, that the copy is on its way, then that it has gone and when another can be
 * asked for (one an hour), or, for seven days after a change of their email, the day one can be (WQ254); asked for sooner,
 * the Worker's words in the toast. A read that fails leaves that note out: the button still asks.
 */
function YourDataSection({ token, writes, show }: { token: Token; writes: AccountWrites; show: Show }) {
  const account = useAccount()
  const press = useAccountPress(token)
  const { state, refresh } = useAccountRead(async (login) => asRead(await writes.exportState(login)), 'data-export', token)
  /** What the press last answered, until the page reads it again. */
  const [asked, setAsked] = useState<AccountExportState | null>(null)
  const email = state.status === 'answer' ? state.answer.email : account.state.status === 'signed_in' ? account.state.me.email : ''
  const copy = asked ?? (state.status === 'answer' ? state.answer : null)
  const note = copy ? dataCopyNote(copy, email) : null

  const download = async () => {
    const result = await press.send('data-export', {}, (login, key) => writes.exportData(login, key))
    if (result === null) return
    if (result.kind === 'done') {
      setAsked(result.answer)
      show({ tone: 'success', words: ACCOUNT_CLOSE_COPY.copyAsked(email) })
      return
    }
    // Asked for already, or the email changed, here or on another device: how things now stand.
    if (result.kind === 'refused') {
      setAsked(null)
      refresh()
    }
    show(failedToast(result, ACCOUNT_CLOSE_COPY.copyNoAnswer))
  }

  return (
    <section aria-labelledby="account-data" data-account-data="" className="flex w-full flex-col gap-16">
      <h2 id="account-data" className="text-label-12 text-text-primary">
        {ACCOUNT_CLOSE_COPY.yourData}
      </h2>
      {/* Figma's one text of two lines. */}
      <p className="text-copy-12 text-text-primary">
        {ACCOUNT_CLOSE_COPY.yourDataWords}
        <br />
        {ACCOUNT_CLOSE_COPY.yourDataClosing}
      </p>
      <div data-account-data-buttons="" className="flex flex-wrap gap-8">
        <SecondaryButton onClick={() => void download()} loading={press.busy !== null} ring>
          {ACCOUNT_CLOSE_COPY.download}
        </SecondaryButton>
        <SecondaryLink href={CLOSE_ADDRESS}>{ACCOUNT_CLOSE_COPY.closeMyAccount}</SecondaryLink>
      </div>
      {note ? (
        <p data-account-data-note="" className="text-copy-12 [overflow-wrap:anywhere] text-text-muted-primary">
          {note}
        </p>
      ) : null}
      <BusyNote busy={press.busy !== null} words={ACCOUNT_CLOSE_COPY.askingForCopy} />
    </section>
  )
}

/**
 * The account's Preferences (W92e; Figma 1062:8110, on a phone 1086:13060), inside AccountShell: the switches and Save
 * preferences, and 64px under them (W92o) Your data. Figma draws no heading over the page: its name is given for a screen
 * reader. Not drawn: the read's states; the switches not read, Your data is still there under Try again.
 */
export function AccountPreferences({
  token,
  ask = ACCOUNT_ASKS.preferences,
  writes = ACCOUNT_WRITES,
}: {
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
  ask?: AccountAsks['preferences']
  writes?: AccountWrites
}) {
  const { state, retry } = useAccountRead(ask, 'preferences', token)
  const { toast, show, close } = useToast()
  return (
    <div data-account-preferences={state.status} className="flex flex-col items-start gap-64">
      <h1 className="sr-only">{SECTION_PAGES.preferences.label}</h1>
      {state.status === 'answer' ? <PreferencesSection start={state.answer} token={token} writes={writes} show={show} /> : null}
      {state.status === 'loading' ? <Loading words={COPY.loadingPreferences} /> : null}
      {state.status === 'fault' || state.status === 'not_found' ? <Fault onRetry={retry} /> : null}
      {state.status !== 'loading' ? <YourDataSection token={token} writes={writes} show={show} /> : null}
      <ToastHost toast={toast} onClose={close} />
    </div>
  )
}
