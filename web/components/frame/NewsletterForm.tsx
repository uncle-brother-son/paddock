'use client'

import { useRef, useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'

import { useTurnstile } from '@/components/modules/checkout/useTurnstile'
import { InputWithSubmit } from '@/components/ui/form-controls/InputWithSubmit'
import { track } from '@/lib/analytics/ga'
import { looksLikeEmail, NEWSLETTER_CHECK_EMAIL, NEWSLETTER_INVALID_EMAIL, NEWSLETTER_NOT_CHECKED, subscribeToNewsletter, type NewsletterResult, type SubscribeToNewsletter } from '@/lib/frame/newsletter'
import { newPressKey } from '@/lib/press-key'

/** The field's prompt, and the same words as its hidden label (docs/build-standards.md, section 1: Forms). */
const PROMPT = 'Enter your email address'

type NewsletterFormProps = {
  /** Stories and tests pass their own; the footer leaves it out and the real one is used. */
  subscribe?: SubscribeToNewsletter
  /** Turnstile's token for a press (null: the check didn't pass), or a story's own; left out, its widget is asked. */
  askToken?: () => Promise<string | null>
}

/**
 * The footer's newsletter field (W73): Figma "InputWithSubmit" (components/ui/form-controls/InputWithSubmit.tsx) in its designed
 * states: empty, focus, filled and error, the message tied to the field and read out at once. Figma draws no success
 * state: a sign-up that works empties the field and says "Check your email to confirm." where the message goes (W106
 * release; Wayne, 16 Dec), and tells a screen reader they are signed up, just before it.
 *
 * W106: it signs them up for real (lib/frame/newsletter.ts), behind Cloudflare's Turnstile. The footer is on every page,
 * so its check (and Cloudflare's script with it) comes only once somebody is in the field.
 */
export function NewsletterForm({ subscribe = subscribeToNewsletter, askToken }: NewsletterFormProps) {
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState(false)
  const [checked, setChecked] = useState(false)
  const turnstile = useTurnstile('newsletter')
  /** The last press and the address it sent: kept after no answer, so the same one sent again is still one sign-up. */
  const press = useRef<{ key: string; sent: string } | null>(null)

  async function deliver(): Promise<NewsletterResult> {
    const sent = email.trim()
    if (!looksLikeEmail(sent)) return { ok: false, message: NEWSLETTER_INVALID_EMAIL }
    // A browser can fill the field in and send it with nobody in it: the check's box has to be there to be asked.
    flushSync(() => setChecked(true))
    const token = await (askToken ?? turnstile.token)()
    if (token === null) return { ok: false, message: NEWSLETTER_NOT_CHECKED }
    const key = press.current?.sent === sent ? press.current.key : newPressKey()
    press.current = { key, sent }
    const result = await subscribe(sent, { key, turnstile: token })
    if (result.ok || !result.again) press.current = null
    return result
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (sending) return
    setSending(true)
    setDone(false)
    const result = await deliver()
    setSending(false)
    if (result.ok) {
      setEmail('')
      setError(null)
      setDone(true)
      track('sign_up', { method: 'newsletter', journey: 'other' })
    } else {
      setError(result.message)
    }
  }

  return (
    // `post`: pressed before the page is ready, the browser sends the form itself, and must never put it in the address.
    <form method="post" onSubmit={submit} onFocus={() => setChecked(true)} noValidate>
      <p aria-live="polite" className="sr-only">
        {done ? 'Thank you. You are signed up.' : ''}
      </p>
      <InputWithSubmit
        label={PROMPT}
        submitLabel="Sign up"
        type="email"
        name="email"
        autoComplete="email"
        required
        value={email}
        onValue={(value) => {
          setEmail(value)
          setError(null)
          setDone(false)
        }}
        error={error}
        done={done ? NEWSLETTER_CHECK_EMAIL : null}
        sending={sending}
      />
      {checked ? turnstile.box : null}
    </form>
  )
}
