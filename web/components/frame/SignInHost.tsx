'use client'

import { usePathname, useRouter } from 'next/navigation'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'

import { SignInModal, type CreateErrors, type NewAccount, type SignInBusy, type SignInStep } from '@/components/modules/sign-in/SignInModal'
import { Overlay } from '@/components/ui/media/Overlay'
import { usePopup } from '@/components/ui/usePopup'
import { track } from '@/lib/analytics/ga'
import type { FrameContent } from '@/lib/frame/content'
import { onLeavingPanels } from '@/lib/frame/leave-panels'
import { listenForSignIn, type SignInRequest } from '@/lib/frame/sign-in'
import { looksLikeEmail } from '@/lib/frame/newsletter'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'
import { askCreate, askLink, askMe, type Linked, type Outcome } from '@/lib/sign-in/account'
import { FINISH_SIGN_IN } from '@/lib/sign-in/next'
import { noteKeepSignedIn, sendCode, signedInLogin, signOutHere, verifyCode, watchSignIn, type SendResult, type VerifyResult } from '@/lib/sign-in/supabase'
import { whoIsSignedIn, type WhoCalls } from '@/lib/sign-in/who'
import { SIGN_IN_COPY as COPY } from '@/lib/sign-in/words'

import { AccountContext, type Account, type AccountState } from './useAccount'

/** The Terms and Privacy pages' addresses (Site settings' picks: lib/frame/content.ts), or null for one not set. */
type LegalPages = FrameContent['legalPages']
const NO_LEGAL_PAGES: LegalPages = { terms: null, privacy: null }

/** How long "Code sent" stands in Resend code's place (Figma's code resent: 6 seconds). */
export const RESENT_FOR_MS = 6000

const EMPTY_ACCOUNT: NewAccount = { firstName: '', lastName: '', mobile: '', news: false }

/** A refusal of create, by the field it names (W85a: `firstName`, `lastName`, `phone`), or for the form. */
function createRefusal(field: string | null, message: string): { errors: CreateErrors; general: string | null } {
  if (field === 'firstName') return { errors: { firstName: message }, general: null }
  if (field === 'lastName') return { errors: { lastName: message }, general: null }
  if (field === 'phone') return { errors: { mobile: message }, general: null }
  return { errors: {}, general: message }
}

/**
 * Who is signed in on this device is lib/sign-in/who.ts's to work out (W85; W92j: a sign-in that has moved on from its
 * record's address asks the Worker's link once more, where the Worker mends it), with the frame's own calls: this
 * browser's login, W85a's who am I and link, and log out here.
 *
 * W92z2: with Supabase's other three (its first word on this browser's session and each sign-in or out after it, the
 * code sent, the code checked) they are the frame's `calls`: the real ones, unless a story gives its own, as the
 * checkout's `auth` is (components/checkout/Checkout.tsx). Create your account's own call is not among them.
 */
export type SignInCalls = WhoCalls & {
  watch: (changed: () => void) => () => void
  sendCode: (email: string, returnTo: string) => Promise<SendResult>
  verifyCode: (email: string, code: string) => Promise<VerifyResult>
}
const REAL_CALLS: SignInCalls = { login: signedInLogin, me: askMe, link: askLink, signOut: signOutHere, watch: watchSignIn, sendCode, verifyCode }

/** Where the popup starts: Create your account for a login with no customer yet, else the email. */
type Opening = { request: SignInRequest; step: SignInStep; email: string; emailError: string | null }

/**
 * The frame's sign-in (W85; docs/url-map.md: a popup over the page the visitor is on, with no address of its own):
 * gives everything inside the frame `useAccount()`, listens on the one `signIn()` seam (lib/frame/sign-in.ts), and
 * draws SignInPopup after the page and the booking panel, so it sits over both.
 */
export function SignInHost({ legalPages = NO_LEGAL_PAGES, calls = REAL_CALLS, children }: { legalPages?: LegalPages; calls?: SignInCalls; children: ReactNode }) {
  const [state, setState] = useState<AccountState>({ status: 'checking' })
  const [opening, setOpening] = useState<Opening | null>(null)
  // Who is signed in, as the frame last learned it, for the listener below. W92z2 (the W92z audit's M-popup): noted where
  // it is learned, in `check` and `logOut`, the only two places `state` is set, and no longer by an effect once the frame
  // had been drawn again. A page's own effect runs before the frame's (AccountShell's, asking for a sign-in when who is
  // signed in changes), as do the lines after a caller's `await check()` (the checkout's code box): each was read who was
  // signed in before, and a new login was shown the email step where Create your account belonged. (Kept beside the two
  // notes, that effect could also put an older answer back for a moment when two looks land together.)
  const stateRef = useRef(state)

  const check = useCallback(async (): Promise<AccountState> => {
    const { state: now, refusal } = await whoIsSignedIn(calls)
    stateRef.current = now
    setState(now)
    // Back from the email's link (/auth/confirm): what is left to do is shown at once.
    if (sessionStorage.getItem(FINISH_SIGN_IN) !== null) {
      sessionStorage.removeItem(FINISH_SIGN_IN)
      if (now.status === 'needs_details') setOpening({ request: {}, step: 'create', email: now.email, emailError: null })
      else if (refusal) setOpening({ request: {}, step: 'email', email: '', emailError: refusal })
    }
    return now
  }, [calls])

  // The first look (Supabase's first word on this browser's session), then again whenever it signs in or out.
  useEffect(() => calls.watch(() => void check()), [calls, check])

  useEffect(
    () =>
      listenForSignIn((request) => {
        const now = stateRef.current
        // WQ132: an email the page gave is filled in (and its code sent, below); a login still to finish comes first.
        setOpening({ request, step: now.status === 'needs_details' ? 'create' : 'email', email: now.status === 'needs_details' ? now.email : (request.email?.trim() ?? ''), emailError: null })
      }),
    []
  )

  // W111, item 8: the cookie banner, over the popup, leads to another page: shut, with no giving up (which is a page of its own).
  useEffect(() => onLeavingPanels(() => setOpening(null)), [])

  const logOut = useCallback(async () => {
    await calls.signOut()
    // W92z2: noted at once, as in `check`: a sign-in asked for straight after is the email step, not the login that has gone.
    const now: AccountState = { status: 'signed_out' }
    stateRef.current = now
    setState(now)
  }, [calls])

  const account = useMemo<Account>(() => ({ state, check, logOut }), [state, check, logOut])

  return (
    <AccountContext value={account}>
      {children}
      <SignInPopup opening={opening} onDone={() => setOpening(null)} check={check} calls={calls} status={state.status} legalPages={legalPages} />
    </AccountContext>
  )
}

type SignInPopupProps = {
  /** Open, and how it starts; null: shut. */
  opening: Opening | null
  /** Shut it (closed, or signed in). */
  onDone: () => void
  check: () => Promise<AccountState>
  /** The frame's calls (W92z2). */
  calls: SignInCalls
  /** Who is signed in, marked on the popup's layer for tests (`data-account`). */
  status: AccountState['status']
  legalPages: LegalPages
}

/**
 * The sign-in popup (W85; Figma SignInModal over a page, 917:2996; on a phone 1176:19632, 1176:19680, 1176:19757):
 * SignInModal on Wayne's Overlay, in the middle of the window from 768px and 16px in from the sides, 80px down, on a
 * phone. It slides up from below the window as the booking panel does, with no fade of its own, while the shade fades
 * in, over the long duration with the smooth curve, both ways (W88, WQ126: Figma's prototype, Homepage to Account and
 * back, runs its Slow spring for 667 ms; the nearer of the two durations is 640); with reduced motion it is just there
 * or not.
 *
 * Passwordless (Supabase): the email is sent a code and a link back to the page (lib/sign-in/supabase.ts); the six
 * digits, once all are in, are checked; then W85a's link: a customer is signed in, and the popup closes back to the
 * page (or goes on to the page asked for: /account from the header's Account); a new email is shown Create your
 * account. The Worker's refusals are shown in its own words. A popup by the build standards (usePopup): focus moves to
 * the step's first field; the page (and the booking panel, when it opened over it) is inert and still; Esc, Close and
 * the shade close it; focus goes back to what opened it.
 */
function SignInPopup({ opening, onDone, check, calls, status, legalPages }: SignInPopupProps) {
  const router = useRouter()
  const pathname = usePathname()
  const titleId = useId()
  const popup = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const open = opening !== null

  const [step, setStep] = useState<SignInStep>('email')
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [wrong, setWrong] = useState(false)
  const [resent, setResent] = useState(false)
  const [codeError, setCodeError] = useState<string | null>(null)
  const [keepSignedIn, setKeepSignedIn] = useState(true)
  const [account, setAccount] = useState<NewAccount>(EMPTY_ACCOUNT)
  const [createErrors, setCreateErrors] = useState<CreateErrors>({})
  const [createError, setCreateError] = useState<string | null>(null)
  // WQ109: what is on its way; its control shows the loading ring. The ref is asked first, so two presses quicker than
  // a redraw can't both go: only one thing is ever on its way.
  const [busy, setBusyState] = useState<SignInBusy | null>(null)
  const onItsWay = useRef<SignInBusy | null>(null)
  const start = (what: SignInBusy): boolean => {
    if (onItsWay.current !== null) return false
    onItsWay.current = what
    setBusyState(what)
    return true
  }
  const finish = () => {
    onItsWay.current = null
    setBusyState(null)
  }

  // Each opening starts afresh, where the opening says.
  const [shown, setShown] = useState<Opening | null>(null)
  if (opening !== shown) {
    setShown(opening)
    if (opening) {
      setStep(opening.step)
      setEmail(opening.email)
      setEmailError(opening.emailError)
      setCode('')
      setWrong(false)
      setResent(false)
      setCodeError(null)
      setKeepSignedIn(true)
      setAccount(EMPTY_ACCOUNT)
      setCreateErrors({})
      setCreateError(null)
      // The ring goes; a request still on its way from before clears the ref itself when it ends.
      setBusyState(null)
    }
  }

  const request = opening?.request
  const giveUp = useCallback(() => {
    request?.onGiveUp?.()
    onDone()
  }, [request, onDone])

  // usePopup focuses Close first; the step's first field to type in then takes it (and again at each new step).
  usePopup({ open, onClose: giveUp, popup, firstFocus: closeButton })
  useEffect(() => {
    if (!open) return
    // Without scrolling: while it slides in from below, the layer would scroll to where the field isn't yet.
    popup.current?.querySelector<HTMLInputElement>('input:not([readonly])')?.focus({ preventScroll: true })
  }, [open, step])

  // "Code sent" goes back to Resend code after 6 seconds.
  useEffect(() => {
    if (!resent) return
    const timer = window.setTimeout(() => setResent(false), RESENT_FOR_MS)
    return () => window.clearTimeout(timer)
  }, [resent])

  /** Signed in with a customer: shut, and on to the page asked for when it isn't this one. */
  const signedIn = useCallback(async () => {
    await check()
    const next = request?.next
    onDone()
    if (next && next !== pathname) router.push(next, { transitionTypes: PAGE_TRANSITION_TYPES })
  }, [check, request, pathname, onDone, router])

  /** After the code: W85a's link, and what it says next. */
  const afterCode = async () => {
    const login = await calls.login()
    const linked: Outcome<Linked> = login ? await calls.link(login.token) : { kind: 'signed_out' }
    if (linked.kind === 'ok') {
      if (linked.answer.status === 'linked') return signedIn()
      setStep('create')
      void check()
      return
    }
    if (linked.kind === 'refused') {
      await calls.signOut()
      void check()
      setStep('email')
      setEmailError(linked.refusal.message)
      return
    }
    setCodeError(COPY.fault)
  }

  const sendTo = async (): Promise<'sent' | string> => {
    const result = await calls.sendCode(email, request?.next ?? pathname)
    if (result === 'sent') return 'sent'
    return result === 'too_soon' ? COPY.tooSoon : result === 'invalid_email' ? COPY.invalidEmail : COPY.fault
  }

  const onSendCode = async () => {
    if (!looksLikeEmail(email)) return setEmailError(COPY.invalidEmail)
    if (!start('email')) return
    setEmailError(null)
    const result = await sendTo()
    finish()
    if (result !== 'sent') return setEmailError(result)
    // A sign-in lasts until log out unless the box is unticked (Wayne, 30 Nov: ticked at first).
    setKeepSignedIn(true)
    noteKeepSignedIn(true)
    setCode('')
    setWrong(false)
    setCodeError(null)
    setStep('code')
  }

  // WQ132 (W90c): opened with an email the page already knew ("Create an account" on a guest's confirmation or signed
  // waiver): its code is sent as soon as the popup has opened, as if it had been typed and the arrow pressed. Once for
  // each opening: the send is its own task after the drawing (never in the drawing itself), marked as it starts.
  const sentFor = useRef<Opening | null>(null)
  useEffect(() => {
    if (!opening || opening.step !== 'email' || !opening.request.email || opening.email === '' || opening.emailError !== null) return
    const timer = window.setTimeout(() => {
      if (sentFor.current === opening) return
      sentFor.current = opening
      void onSendCode()
    }, 0)
    return () => window.clearTimeout(timer)
    // `onSendCode` is this drawing's, which holds the opening's email.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening])

  const onResend = async () => {
    if (resent || !start('resend')) return
    setCodeError(null)
    const result = await sendTo()
    finish()
    if (result !== 'sent') return setCodeError(result)
    setCode('')
    setWrong(false)
    setResent(true)
  }

  const onCode = async (typed: string) => {
    setCode(typed)
    setWrong(false)
    setCodeError(null)
    if (typed.length < 6 || !start('check')) return
    noteKeepSignedIn(keepSignedIn)
    const result = await calls.verifyCode(email, typed)
    if (result === 'signed_in') await afterCode()
    else if (result === 'wrong') setWrong(true)
    else setCodeError(result === 'too_soon' ? COPY.tooSoon : COPY.fault)
    finish()
  }

  const onKeepSignedIn = (keep: boolean) => {
    setKeepSignedIn(keep)
    noteKeepSignedIn(keep)
  }

  const onChangeEmail = () => {
    setStep('email')
    setCode('')
    setWrong(false)
    setCodeError(null)
  }

  const onCreate = async () => {
    if (!start('create')) return
    setCreateErrors({})
    setCreateError(null)
    const login = await calls.login()
    const made: Outcome<Linked> = login
      ? await askCreate(login.token, { firstName: account.firstName, lastName: account.lastName, phone: account.mobile.trim() || null, marketingConsent: account.news })
      : { kind: 'signed_out' }
    if (made.kind === 'ok') {
      // W109: the one place a website account is made.
      track('account_created', { journey: 'other' })
      finish()
      return signedIn()
    }
    finish()
    if (made.kind === 'refused') {
      if (made.refusal.reason === 'email_linked_elsewhere') {
        await calls.signOut()
        void check()
      }
      const { errors, general } = createRefusal(made.refusal.field, made.refusal.message)
      setCreateErrors(errors)
      setCreateError(general)
      return
    }
    setCreateError(COPY.fault)
  }

  return (
    // A layer of its own above the booking panel (both are z-30; this one comes later), holding its own shade.
    <div data-frame-popup="" className="pointer-events-none fixed inset-0 z-30">
      {/* The shade is drawn here; a press on it lands on the layer above it, which closes the popup as the shade would. */}
      <Overlay open={open} opening="duration-long" />
      {/* Above the shade (z-20), as every popup is (z-30): with no z-index of its own the shade, a positioned layer,
          painted over the popup (live bug, 28 Nov). */}
      <div
        data-lenis-prevent=""
        data-sign-in="layer"
        data-account={status}
        className={`absolute inset-0 z-30 flex flex-col overflow-y-auto ${open ? 'pointer-events-auto' : ''}`}
        onClick={(event) => event.target === event.currentTarget && giveUp()}
      >
        <div
          ref={popup}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          data-sign-in="popup"
          // On a phone 16px in from the sides and 80px down (Figma 1176:19632 draws 96, which is no step of the spacing
          // scale: the nearest, 80, as W73's rule); from 768px 462px wide in the middle of the window (917:2996), by
          // its margins, so a popup taller than the window scrolls from its top. Shut, it waits below the window; shown
          // at once on opening, so focus can move in, and hidden once it has slid away.
          className={`mx-16 mt-80 mb-16 duration-long ease-smooth md:m-auto md:w-[462px] ${open ? 'visible translate-y-0 transition-[translate]' : 'invisible translate-y-[100dvh] transition-[translate,visibility]'}`}
        >
          {shown ? (
            <SignInModal
              step={step}
              titleId={titleId}
              termsHref={legalPages.terms}
              privacyHref={legalPages.privacy}
              onClose={giveUp}
              closeButton={closeButton}
              busy={busy}
              email={email}
              onEmail={(typed) => {
                setEmail(typed)
                setEmailError(null)
              }}
              emailError={emailError}
              onSendCode={() => void onSendCode()}
              code={code}
              onCode={(typed) => void onCode(typed)}
              wrong={wrong}
              resent={resent}
              codeError={codeError}
              keepSignedIn={keepSignedIn}
              onKeepSignedIn={onKeepSignedIn}
              onChangeEmail={onChangeEmail}
              onResend={() => void onResend()}
              account={account}
              onAccount={setAccount}
              createErrors={createErrors}
              createError={createError}
              onCreate={() => void onCreate()}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}
