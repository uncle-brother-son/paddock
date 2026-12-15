'use client'

import { useEffect, useId, useRef, useState, type FormEvent } from 'react'

import { Icon } from '@/components/brand/Icon'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { RESENT_FOR_MS } from '@/components/frame/SignInHost'
import { useAccount } from '@/components/frame/useAccount'
import { BigButton, BigSecondaryButton } from '@/components/ui/buttons/Button'
import { CodeInput } from '@/components/ui/form-controls/CodeInput'
import { TextInput } from '@/components/ui/form-controls/Field'
import { Overlay } from '@/components/ui/media/Overlay'
import { THERE_WHEN_EMPTY } from '@/components/ui/said'
import { BusyNote } from '@/components/ui/Spinner'
import { usePopup } from '@/components/ui/usePopup'
import { afterEmailCheck, afterEmailCodeSent, afterEmailSync, codeStillStands, type EmailChangeSeam } from '@/lib/account/email-change'
import { ACCOUNT_EMAIL_COPY as COPY } from '@/lib/account/words'
import type { AccountWrites } from '@/lib/account/writes'
import { confirmEmailChange, sendEmailChangeCode } from '@/lib/sign-in/supabase'

import { PressLink } from './account-parts'
import { loginToken, useAccountPress } from './useAccountPress'

/**
 * The popup's steps:
 * - `email`: the new address, to send a code to (Figma 1180:23962);
 * - `code`: the six digits sent to it (1399:38299; on a phone 1180:24087);
 * - `finish`: the code is confirmed (the sign-in has the new address) and the account's record hasn't followed yet:
 *   why, with Try again (not drawn).
 */
type Step = 'email' | 'code' | 'finish'

/** What is on its way (WQ109: its control shows the loading ring): the check and the code's sending, the code's check, a new code, the record's update. */
type Busy = 'send' | 'check' | 'resend' | 'sync'

/** Supabase's own two calls (lib/sign-in/supabase.ts). */
const SUPABASE: EmailChangeSeam = { send: sendEmailChangeCode, confirm: confirmEmailChange }

/** The record's update: one press, with its key (kept after no answer, so Try again is the same press). */
const SYNC_PRESS = 'email-sync'

const BUSY_WORDS: Record<Busy, string> = { send: COPY.sendingCode, check: COPY.checkingCode, resend: COPY.sendingNewCode, sync: COPY.updating }

type EmailChangePopupProps = {
  open: boolean
  /** The Worker's check (before a code is sent) and its sync (once the code is confirmed). */
  calls: Pick<AccountWrites, 'emailCheck' | 'emailSync'>
  /** Supabase's two calls; a story gives its own. */
  seam?: EmailChangeSeam | undefined
  /** The login's token; a story gives its own. */
  token: (() => Promise<string | null>) | undefined
  onClose: () => void
  /** The account's record holds the new address: the page closes the popup, shows it and says so. */
  onChanged: (email: string) => void
  /**
   * Closed once the sign-in had the new address, with the record not known to have followed (the update refused, or
   * not answered): the page closes the popup and asks who is signed in again, which is where the record is mended.
   */
  onUnfinished: () => void
}

/**
 * W92j (Q-A6 / WQ238): Figma's "Change email" popups (02 Designs - Stage 1): the new email (1180:23962, drawn on a
 * phone only; G2: on a wider window it is built from it, at the code popup's width) and the code (1399:38299; on a phone
 * 1180:24087). Dark, on Surface/Primary with 4px corners, 16px inside and 32px between its parts: ModalHeader (its title
 * in Label 12, Close at the right), then
 * - new email: "Enter your new email address. We’ll send a 6-digit code to it to confirm the change." in Copy 14; the
 *   Input "New email address"; Send code (Button primary, Big) and Cancel (secondary, Big), the whole width, 8px apart;
 * - code: CodeInput; "Sent to <the new address>" in Copy 12 with Change and Resend code (Link 12, muted, underlined),
 *   8px apart; "Your email changes once the code is confirmed. Until then, keep using your current email to sign in."
 *   in Copy 12 Text/Muted Primary; Cancel.
 *
 * Send code asks the Worker whether the address can be the account's (POST email/check: an address, not theirs
 * already, no other customer's; its refusals under the field in its own words), then asks Supabase to change the
 * sign-in's email, which sends ONE 6-digit code to the NEW address (lib/sign-in/supabase.ts). The six digits, once all
 * are in, are confirmed with Supabase: right, and the sign-in has the new address and this browser a new session.
 * Then the Worker makes the account's record follow (POST email/sync, a press with its key and nothing in its body: the
 * Worker reads the address from the sign-in, never from the page), tells the old address, and the page says "Email
 * updated". What each answer leads to is lib/account/email-change.ts's.
 *
 * Not drawn (the W92j report lists them): a refusal under the field; a wrong or expired code (every box in its error
 * state, the sign-in popup's words 8px beneath); "Code sent" in Resend code's place for 6 seconds; Supabase's own wait
 * between codes; the loading ring on Send code, and in Resend code's place while the code is checked, a new one sent
 * or the record updated (WQ109); `finish`.
 *
 * The popup is the card popup's (components/account/CardPopup.tsx): a layer of its own with its shade, 16px in from a
 * phone's sides and 80 down (Figma 96: W73's nearest step), 576 wide in the middle of a wider window (as the code popup
 * is drawn), scrolling when taller than the window, rising from below while the shade fades in. By the build standards
 * (usePopup): focus moves to the step's field (Close first), and to Close when what had it goes; the page behind is
 * inert; Esc, Close, Cancel and the shade close it, but not while something is on its way (its answer must be seen).
 */
export function EmailChangePopup({ open, calls, seam = SUPABASE, token = loginToken, onClose, onChanged, onUnfinished }: EmailChangePopupProps) {
  const titleId = useId()
  const messageId = useId()
  const popup = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const account = useAccount()
  const press = useAccountPress(token)

  const [step, setStep] = useState<Step>('email')
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  /** The address the last code of this opening went to (as the record would hold it), which the code is confirmed against. */
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [wrong, setWrong] = useState(false)
  const [codeError, setCodeError] = useState<string | null>(null)
  const [resent, setResent] = useState(false)
  // W92z2 (the W92z audit's M-a11y 3 and 4): counts the times the first of the six boxes is to take the focus: a code
  // refused (the focus was left in the sixth), and a code sent again (its link goes while "Code sent" stands there,
  // and the focus went with it). As Close your account does (AccountClose.tsx).
  const [toBoxes, setToBoxes] = useState(0)
  useEffect(() => {
    if (toBoxes > 0) popup.current?.querySelector<HTMLInputElement>('[data-code-input] input')?.focus()
  }, [toBoxes])
  const [unfinished, setUnfinished] = useState<{ words: string; again: boolean } | null>(null)
  /** The sign-in has the new address (the code confirmed, or it had it already): closing now leaves the record to be mended. */
  const [signInChanged, setSignInChanged] = useState(false)

  // WQ109: what is on its way. The ref is asked first, so two presses quicker than a redraw can't both go: only one
  // thing is ever on its way (it may move on from one to the next: the record's update straight after the code).
  const [busy, setBusy] = useState<Busy | null>(null)
  const onItsWay = useRef(false)
  const start = (what: Busy): boolean => {
    if (onItsWay.current) return false
    onItsWay.current = true
    setBusy(what)
    return true
  }
  const end = () => {
    onItsWay.current = false
    setBusy(null)
  }

  // Opened again, it starts afresh (state adjusted as the popup is drawn: React's way for a change of what it is given).
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setStep('email')
      setEmail('')
      setEmailError(null)
      setSentTo(null)
      setCode('')
      setWrong(false)
      setCodeError(null)
      setResent(false)
      setUnfinished(null)
      setSignInChanged(false)
    }
  }

  const close = () => {
    if (busy !== null) return
    if (signInChanged) onUnfinished()
    else onClose()
  }
  usePopup({ open, onClose: close, popup, firstFocus: closeButton })

  // usePopup focuses Close first; the step's first field then takes the focus (and again at each new step). A step with
  // no field (`finish`) keeps the focus in the popup: on Close, when what had it has gone.
  useEffect(() => {
    if (!open) return
    const field = popup.current?.querySelector<HTMLInputElement>('input')
    // Without scrolling: while it slides in from below, the layer would scroll to where the field isn't yet.
    if (field) field.focus({ preventScroll: true })
    else if (popup.current && !popup.current.contains(document.activeElement)) closeButton.current?.focus({ preventScroll: true })
  }, [open, step])

  // "Code sent" goes back to Resend code after 6 seconds (the sign-in popup's).
  useEffect(() => {
    if (!resent) return
    const timer = window.setTimeout(() => setResent(false), RESENT_FOR_MS)
    return () => window.clearTimeout(timer)
  }, [resent])

  /** A sign-in the Worker or Supabase no longer takes: the frame asks again who is signed in (AccountShell then asks them to sign in). */
  const signedOut = () => {
    void account.check()
    onClose()
  }

  /** The record takes the sign-in's address (the Worker reads it from the login: `address` only tells this press from another). */
  const sync = async (address: string) => {
    setBusy('sync')
    const result = await press.send(SYNC_PRESS, address, (login, key) => calls.emailSync(login, key))
    const next = afterEmailSync(result ?? { kind: 'no_answer' })
    if (next.then === 'changed') return onChanged(next.email)
    // The press's own hook has asked the frame who is signed in.
    if (next.then === 'gone') return onClose()
    setUnfinished({ words: next.words, again: next.again })
    setStep('finish')
  }

  const toCodeStep = (address: string) => {
    setSentTo(address)
    setCode('')
    setWrong(false)
    setCodeError(null)
    setResent(false)
    setStep('code')
  }

  const onSendCode = async (event: FormEvent) => {
    event.preventDefault()
    // An empty field is not sent to be judged; what is an address is the Worker's to say.
    if (email.trim() === '') return setEmailError(COPY.invalid)
    if (!start('send')) return
    setEmailError(null)
    try {
      const login = await token().catch(() => null)
      const checked = afterEmailCheck(login ? await calls.emailCheck(login, email) : { kind: 'signed_out' })
      if (checked.then === 'gone') return signedOut()
      if (checked.then === 'refused') return setEmailError(checked.words)
      const sent = await seam.send(checked.email)
      // The code this opening already sent to that address still stands (Supabase's wait): back to it.
      if (codeStillStands(sent, checked.email, sentTo)) return toCodeStep(checked.email)
      const next = afterEmailCodeSent(sent)
      if (next.then === 'gone') return signedOut()
      if (next.then === 'refused') return setEmailError(next.words)
      if (next.then === 'sync') {
        // The sign-in has that address already (a change confirmed before, whose record never followed): no code is owed.
        setSentTo(checked.email)
        setSignInChanged(true)
        return await sync(checked.email)
      }
      toCodeStep(checked.email)
    } finally {
      end()
    }
  }

  const onCode = async (typed: string) => {
    setCode(typed)
    setWrong(false)
    setCodeError(null)
    if (typed.length < 6 || sentTo === null || !start('check')) return
    try {
      const checked = await seam.confirm(sentTo, typed)
      if (checked === 'confirmed') {
        setSignInChanged(true)
        return await sync(sentTo)
      }
      if (checked === 'wrong') {
        setWrong(true)
        setToBoxes((times) => times + 1)
        return
      }
      setCodeError(checked === 'too_soon' ? COPY.tooSoon : COPY.checkFault)
    } finally {
      end()
    }
  }

  const onResend = async () => {
    if (resent || sentTo === null || !start('resend')) return
    setCodeError(null)
    try {
      const next = afterEmailCodeSent(await seam.send(sentTo))
      if (next.then === 'gone') return signedOut()
      if (next.then === 'refused') return setCodeError(next.words)
      if (next.then === 'sync') {
        // Confirmed meanwhile (the code typed in another tab): only the record is left.
        setSignInChanged(true)
        return await sync(sentTo)
      }
      setCode('')
      setWrong(false)
      setResent(true)
      setToBoxes((times) => times + 1)
    } finally {
      end()
    }
  }

  /** Back to the address, as it was typed; the code sent to it still stands until another is sent. */
  const onChangeAddress = () => {
    if (busy !== null) return
    setStep('email')
    setCode('')
    setWrong(false)
    setCodeError(null)
    setResent(false)
  }

  const onTryAgain = async () => {
    if (sentTo === null || !start('sync')) return
    try {
      await sync(sentTo)
    } finally {
      end()
    }
  }

  const working = busy !== null
  // The code step has no button of its own (the code is checked once six digits are in): while it is checked, a new
  // one is sent or the record is updated, the ring stands in Resend code's place (WQ109, as the sign-in popup's).
  const codeMessage = wrong ? COPY.wrongCode : codeError

  return (
    // A layer of its own above the page (z-30), holding its own shade, as the sign-in popup's.
    <div data-frame-popup="" data-email-change="host" className="pointer-events-none fixed inset-0 z-30">
      {/* The shade is drawn here; a press on it lands on the layer above it, which closes the popup as the shade would. */}
      <Overlay open={open} opening="duration-long" />
      {/* It scrolls (a popup taller than the window) only while open: shut, the popup waiting below the window would make
          it a region to scroll with nothing in it to reach by keyboard (the page keeps the popup drawn, shut). */}
      <div
        data-lenis-prevent=""
        data-email-change="layer"
        className={`absolute inset-0 z-30 flex flex-col ${open ? 'pointer-events-auto overflow-y-auto' : 'overflow-hidden'}`}
        onClick={(event) => event.target === event.currentTarget && close()}
      >
        <div
          ref={popup}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          data-email-change="popup"
          // Shut, it waits below the window; shown at once on opening, so focus can move in, and hidden once it has slid away.
          className={`mx-16 mt-80 mb-16 duration-long ease-smooth md:m-auto md:w-[576px] ${open ? 'visible translate-y-0 transition-[translate]' : 'invisible translate-y-[100dvh] transition-[translate,visibility]'}`}
        >
          <div data-theme="dark" data-email-change="modal" data-step={step} className="flex flex-col gap-32 rounded-s bg-surface-primary p-16">
            <div className="flex items-center justify-between gap-16">
              <h2 id={titleId} className="text-label-12 text-text-primary">
                {step === 'code' ? COPY.codeTitle : COPY.title}
              </h2>
              {/* Figma's CloseButton, as the toast's: 12px tall, the MenuButton centred in it (its padding reaching above and below). */}
              <div className="flex h-12 shrink-0 items-center">
                <button ref={closeButton} type="button" onClick={close} {...(working ? { 'aria-disabled': true } : {})} className={FRAME_BUTTON}>
                  <Icon name="close" />
                  <FrameButtonLabel>{COPY.close}</FrameButtonLabel>
                </button>
              </div>
            </div>

            {step === 'email' ? (
              <>
                <p className="text-copy-14 text-text-primary">{COPY.intro}</p>
                <form data-email-change="form" noValidate onSubmit={(event) => void onSendCode(event)} className="flex flex-col gap-32">
                  <TextInput
                    label={COPY.newEmail}
                    type="email"
                    name="email"
                    autoComplete="email"
                    inputMode="email"
                    maxLength={320}
                    value={email}
                    onValue={(typed) => {
                      setEmail(typed)
                      setEmailError(null)
                    }}
                    error={emailError}
                  />
                  <div data-email-change="buttons" className="flex flex-col gap-8">
                    <BigButton type="submit" loading={working} ring>
                      {COPY.sendCode}
                    </BigButton>
                    <BigSecondaryButton onClick={close} disabled={working}>
                      {COPY.cancel}
                    </BigSecondaryButton>
                  </div>
                </form>
              </>
            ) : null}

            {step === 'code' && sentTo !== null ? (
              <>
                <div className="flex flex-col gap-8">
                  <CodeInput label={COPY.code} value={code} onValue={(typed) => void onCode(typed)} invalid={wrong} {...(codeMessage ? { describedBy: messageId } : {})} />
                  {/* W92z2 (M-a11y 3): in the page before its words (it was not displayed until it had them, which a
                      screen reader often skips); empty, it takes no room. */}
                  <div aria-live="assertive" className={THERE_WHEN_EMPTY}>
                    {codeMessage ? (
                      <p id={messageId} data-email-change="code-error" className="text-copy-12 text-text-error">
                        {codeMessage}
                      </p>
                    ) : null}
                  </div>
                </div>
                <div data-email-change="sent-row" className="flex flex-wrap items-start gap-8 text-copy-12">
                  <p className="min-w-0 text-copy-12 [overflow-wrap:anywhere] text-text-primary">{COPY.sentTo(sentTo)}</p>
                  <PressLink onPress={onChangeAddress} unavailable={working}>
                    {COPY.change}
                  </PressLink>
                  {/* "Code sent" stands where Resend code was for 6 seconds (the sign-in popup's code resent), read out
                      as it comes; a flex box, so what it holds stays trimmed to its capitals beside the other two. */}
                  <span aria-live="polite" className="flex">
                    {resent && !working ? (
                      <span className="text-link-12 text-text-muted-primary">{COPY.resent}</span>
                    ) : (
                      <PressLink onPress={() => void onResend()} busy={working}>
                        {COPY.resend}
                      </PressLink>
                    )}
                  </span>
                </div>
                <p data-email-change="note" className="text-copy-12 text-text-muted-primary">
                  {COPY.codeNote}
                </p>
                <BigSecondaryButton onClick={close} disabled={working}>
                  {COPY.cancel}
                </BigSecondaryButton>
              </>
            ) : null}

            {step === 'finish' && unfinished ? (
              <>
                <p role="alert" data-email-change="unfinished" className="text-copy-14 text-text-primary">
                  {unfinished.words}
                </p>
                <div data-email-change="buttons" className="flex flex-col gap-8">
                  {unfinished.again ? (
                    <BigButton onClick={() => void onTryAgain()} loading={working} ring>
                      {COPY.tryAgain}
                    </BigButton>
                  ) : null}
                  <BigSecondaryButton onClick={close} disabled={working}>
                    {COPY.close}
                  </BigSecondaryButton>
                </div>
              </>
            ) : null}

            <BusyNote busy={working} words={busy ? BUSY_WORDS[busy] : ''} />
          </div>
        </div>
      </div>
    </div>
  )
}
