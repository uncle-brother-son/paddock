'use client'

import { useState, type FormEvent } from 'react'

import { ToastHost, useToast } from '@/components/components/feedback/Toast'
import { Button } from '@/components/ui/buttons/Button'
import { Checkbox } from '@/components/ui/form-controls/Checkbox'
import type { CustomerPreferences } from '@/contracts/customer-account'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { preferencesInputOf, type PreferencesForm } from '@/lib/account/details'
import { SECTION_PAGES } from '@/lib/account/sections'
import { ACCOUNT_DETAILS_COPY as COPY } from '@/lib/account/words'
import { ACCOUNT_WRITES, type AccountWrites } from '@/lib/account/writes'

import { Fault, Loading } from './account-parts'
import { failedToast, useAccountPress } from './useAccountPress'
import { useAccountRead } from './useAccountRead'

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
function PreferencesSection({ start, token, writes }: { start: CustomerPreferences; token: (() => Promise<string | null>) | undefined; writes: AccountWrites }) {
  /** The switches as the Worker last gave them: the read, then each save's answer. */
  const [saved, setSaved] = useState<CustomerPreferences>(start)
  const [form, setForm] = useState<PreferencesForm>(start)
  const { toast, show, close } = useToast()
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
      <ToastHost toast={toast} onClose={close} />
    </form>
  )
}

/**
 * The account's Preferences (W92e; Figma 1062:8110, on a phone 1086:13060), inside AccountShell: the switches and Save
 * preferences. Figma's Your data, 64px under them (Download my data, Close my account, and the words that offer them),
 * is W92o's: not built until then (WQ198: hidden, not inert; lib/account/presses.ts). Figma draws no heading over the
 * page: its name is given for a screen reader. Not drawn: the read's states.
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
  return (
    <div data-account-preferences={state.status} className="flex flex-col items-start gap-64">
      <h1 className="sr-only">{SECTION_PAGES.preferences.label}</h1>
      {state.status === 'answer' ? <PreferencesSection start={state.answer} token={token} writes={writes} /> : null}
      {state.status === 'loading' ? <Loading words={COPY.loadingPreferences} /> : null}
      {state.status === 'fault' || state.status === 'not_found' ? <Fault onRetry={retry} /> : null}
    </div>
  )
}
