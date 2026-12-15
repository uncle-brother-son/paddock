'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'

import { RESENT_FOR_MS } from '@/components/frame/SignInHost'
import { useAccount } from '@/components/frame/useAccount'
import { Button, SecondaryButton } from '@/components/ui/buttons/Button'
import { Checkbox } from '@/components/ui/form-controls/Checkbox'
import { CODE_LENGTH, CodeInput } from '@/components/ui/form-controls/CodeInput'
import { BackLink } from '@/components/ui/navigation/BackLink'
import { THERE_WHEN_EMPTY } from '@/components/ui/said'
import { BusyNote } from '@/components/ui/Spinner'
import type { AccountCloseCodeOutput, AccountCloseQuote } from '@/contracts/account-close'
import { closeView, codeStillStands, refusedQuoteOf, showsAgain, type CloseBlockerRow, type ClosedView } from '@/lib/account/close'
import { leaveAccountPage } from '@/lib/account/leaving'
import { SECTION_PAGES } from '@/lib/account/sections'
import { ACCOUNT_CLOSE_COPY as COPY } from '@/lib/account/words'
import { ACCOUNT_WRITES, asRead, type AccountWrite, type AccountWrites } from '@/lib/account/writes'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'

import { Fault, Loading, PressLink, SecondaryLink } from './account-parts'
import { CloseParts } from './AccountClosed'
import { useShowClosed } from './useAccountClosed'
import { useAccountPress } from './useAccountPress'
import { useAccountRead } from './useAccountRead'
import { usePageTop } from './usePageTop'

/** The page's two presses, each with its key: the code's sending (Send code and Resend code alike), and the close. */
const SEND = 'close-code'
const CLOSE = 'close-account'

/**
 * What has to be sorted out first (Figma 1067:8033, on a phone 1086:13568), on the panel: a row each, 32px apart: its
 * title in Label 12; 16px under it what it is about, in Copy 12 a line each, 8px apart; 16px under that what to do, in
 * Text/Muted Primary; and its button at the right (Button Type=secondary, Big=No), on a phone 16px under the words.
 */
function Blockers({ rows }: { rows: readonly CloseBlockerRow[] }) {
  return (
    <ul data-close-blockers="" className="flex w-full flex-col gap-32 rounded-s bg-surface-card p-16">
      {rows.map((row) => (
        <li key={row.key} data-close-blocker={row.key} className="flex flex-col items-start gap-16 md:flex-row md:justify-between">
          <div className="flex min-w-0 flex-col gap-16">
            <h2 className="text-label-12 text-text-primary">{row.title}</h2>
            {row.lines.length > 0 ? (
              <div className="flex flex-col gap-8">
                {row.lines.map((line, index) => (
                  <p key={`${index}:${line}`} className="text-copy-12 text-text-primary">
                    {line}
                  </p>
                ))}
              </div>
            ) : null}
            <p className="text-copy-12 text-text-muted-primary">{row.note}</p>
          </div>
          <SecondaryLink href={row.link.href}>{row.link.words}</SecondaryLink>
        </li>
      ))}
    </ul>
  )
}

/**
 * Close my account (W92o; Figma 02 Designs - Stage 1), inside AccountShell, at /account/close. What it shows is the
 * Worker's quote (lib/account/close.ts):
 * - something to sort out first (1067:7981, on a phone 1086:13564; not drawn: money owed, either way (G12, WQ243), and a
 *   membership that hasn't ended (WQ253)): the list, each thing with the button that goes to it;
 * - the account's email changed in the last seven days (WQ254, not drawn): the day it can be closed, in the sentence under
 *   the title, with the list, if there is one, to sort out meanwhile;
 * - what closing does (1067:8100, 1086:13791): the pass sessions lost, what we keep, then Confirm: the tick, where the code
 *   will go, Send code and Keep my account. G13: with no pass there is no panel and no tick; the code alone confirms it.
 *   What Figma says there of a membership is left out: nobody who still has one gets this far;
 * - enter code (1086:13933, 1086:14140), in Confirm's place once a code has gone: the six digits, "Sent to ..." with
 *   Resend code, that it can't be undone, and Close my account. The digits are never sent by themselves: the button
 *   closes the account;
 * - the account closed (1067:8329): AccountShell's (AccountClosed), as this page goes with the sign-in.
 *
 * The close sends the code and the passes shown, as they came (Q18). If they have changed, or something has come up since
 * (a booking made at the desk, the email changed on another device), the Worker refuses, and the page shows what it now
 * says, from the top, to be confirmed afresh. A refusal of the code is under its boxes; any other is over the buttons, in
 * the Worker's words.
 *
 * No answer: the account may have closed, and the page says only that it couldn't confirm it. Pressed again, a press finds
 * out: once an account has closed its login is no customer's (`notLinked`), which, after a close of this page's own with
 * no answer, is that close gone through. Any other login the Worker won't take makes the frame ask again who is signed in
 * (AccountShell then asks them to sign in).
 *
 * Not drawn (the W92o report lists them): the read's states; the tick missing; a code refused (every box in its error
 * state, the words 8px beneath, as the sign-in popup's); "Code sent" in Resend code's place for 6 seconds; the loading
 * ring on a press (WQ109), the others unavailable meanwhile; the words over the buttons.
 */
export function AccountClose({
  token,
  writes = ACCOUNT_WRITES,
}: {
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
  writes?: Pick<AccountWrites, 'closeQuote' | 'closeCode' | 'close'>
}) {
  const confirmId = useId()
  const keepId = useId()
  const codeWordsId = useId()
  const router = useRouter()
  const account = useAccount()
  const showClosed = useShowClosed()
  const toTop = usePageTop()
  const { state, retry } = useAccountRead(async (login) => asRead(await writes.closeQuote(login)), 'close', token)
  const press = useAccountPress(token, { asksWho: false })
  const heading = useRef<HTMLHeadingElement>(null)
  const form = useRef<HTMLFormElement>(null)

  /** What a refusal gave: how things now stand, in place of what the page read. */
  const [given, setGiven] = useState<AccountCloseQuote | null>(null)
  const quote = given ?? (state.status === 'answer' ? state.answer : null)
  const view = quote ? closeView(quote) : null

  const [ticked, setTicked] = useState(false)
  const [tickMissing, setTickMissing] = useState(false)
  /** A code has gone: its six boxes are where the tick was. */
  const [coding, setCoding] = useState(false)
  const [code, setCode] = useState('')
  const [codeWords, setCodeWords] = useState<string | null>(null)
  const [resent, setResent] = useState(false)
  /** Why a press didn't go through, over the buttons. */
  const [pressWords, setPressWords] = useState<string | null>(null)
  /** The Worker's words when what was confirmed has changed (Q18), over the new figures. */
  const [changed, setChanged] = useState<string | null>(null)
  /** Counts the times the six boxes are to take the focus: a code sent or refused. */
  const [toBoxes, setToBoxes] = useState(0)

  /** The last code this page had sent, while it can be used. */
  const lastCode = useRef<AccountCloseCodeOutput | null>(null)
  /** A close that got no answer, as its last page: it may have gone through. */
  const unanswered = useRef<ClosedView | null>(null)
  /** The customer has left the page (the header, Back) with a press still on its way: known as the page goes, not a moment after. */
  const gone = useRef(false)
  useLayoutEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
    }
  }, [])

  useEffect(() => {
    if (toBoxes > 0) form.current?.querySelector('input')?.focus()
  }, [toBoxes])

  // "Code sent" goes back to Resend code after 6 seconds (the sign-in popup's).
  useEffect(() => {
    if (!resent) return
    const timer = window.setTimeout(() => setResent(false), RESENT_FOR_MS)
    return () => window.clearTimeout(timer)
  }, [resent])

  /**
   * The account has closed: the shell shows its last page, then this device is signed out. Someone who has left the page
   * meanwhile is shown none; from another of the account's pages they go home, as at Log out.
   */
  const closed = async (last: ClosedView) => {
    if (!gone.current) showClosed(last)
    else if (leaveAccountPage()) router.push('/', { transitionTypes: PAGE_TRANSITION_TYPES })
    await account.logOut()
  }

  /** How things now stand, from the top, to be confirmed afresh; a refusal that gave none is read again. */
  const showAgain = (refusal: AccountWrite<unknown>, words: string | null) => {
    const now = refusedQuoteOf(refusal)
    setGiven(now)
    if (now === null) retry()
    setChanged(words)
    setTicked(false)
    setTickMissing(false)
    setCoding(false)
    setCode('')
    setCodeWords(null)
    setResent(false)
    toTop(heading.current)
  }

  /** What a press that wasn't done leads to, the two alike; `noAnswer`: the page's own words when there was none. */
  const notDone = async (result: Exclude<AccountWrite<unknown>, { kind: 'done' }>, noAnswer: string) => {
    if (result.kind === 'signed_out') {
      if (result.notLinked && unanswered.current) return closed(unanswered.current)
      if (!gone.current) await account.check()
      return
    }
    if (gone.current) return
    if (result.kind !== 'refused') return setPressWords(noAnswer)
    if (showsAgain(result)) return showAgain(result, result.reason === 'figures_changed' ? result.message : null)
    setPressWords(result.message)
  }

  const refuseCode = (words: string) => {
    setCodeWords(words)
    setToBoxes((times) => times + 1)
  }

  const sendCode = async () => {
    setPressWords(null)
    setCodeWords(null)
    const result = await press.send(SEND, {}, (login, key) => writes.closeCode(login, key))
    if (result === null) return
    // Asked for again too soon from the tick (the figures changed, say): the last code still stands, so on to its boxes.
    const stands = !coding && result.kind === 'refused' && result.reason === 'too_soon' && codeStillStands(lastCode.current)
    if (result.kind !== 'done' && !stands) return notDone(result, COPY.sendFault)
    if (result.kind === 'done') {
      lastCode.current = result.answer
      setCode('')
      setResent(coding)
    }
    setCoding(true)
    setToBoxes((times) => times + 1)
  }

  const onSendCode = async (event: FormEvent) => {
    event.preventDefault()
    if (view?.kind === 'confirm' && view.tick !== null && !ticked) {
      setTickMissing(true)
      form.current?.querySelector('input')?.focus()
      return
    }
    await sendCode()
  }

  const onClose = async (event: FormEvent) => {
    event.preventDefault()
    if (view?.kind !== 'confirm') return
    if (code.length < CODE_LENGTH) return refuseCode(COPY.enterCode)
    setPressWords(null)
    setCodeWords(null)
    const sent = { code, confirmed: view.confirmed }
    const result = await press.send(CLOSE, sent, (login, key) => writes.close(login, key, sent))
    if (result === null) return
    if (result.kind === 'done') return closed(view.closed)
    if (result.kind === 'no_answer' || result.kind === 'stuck') unanswered.current = view.closed
    if (result.kind === 'refused' && result.field === 'code') {
      if (result.reason === 'code_expired') lastCode.current = null
      return refuseCode(result.message)
    }
    return notDone(result, COPY.closeNoAnswer)
  }

  const working = press.busy !== null
  /** The page has something to say (its title is seen): until then its name is for a screen reader. */
  const titled = view !== null || state.status === 'not_found'
  const pressError = pressWords ? (
    <p role="alert" data-close-error="" className="text-copy-12 text-text-error">
      {pressWords}
    </p>
  ) : null
  const keep = (
    <SecondaryButton onClick={() => router.push(SECTION_PAGES.preferences.path, { transitionTypes: PAGE_TRANSITION_TYPES })} disabled={working}>
      {COPY.keepMyAccount}
    </SecondaryButton>
  )

  return (
    <div data-account-close={view ? (view.kind === 'confirm' && coding ? 'code' : view.kind) : state.status} className="flex flex-col items-start gap-32">
      <BackLink href={SECTION_PAGES.preferences.path}>{COPY.back}</BackLink>
      {/* One heading from the page's first moment to its last: the focus its arrival is given stays with it. */}
      <div data-page-intro="" className={titled ? 'flex w-full flex-col gap-16' : 'contents'}>
        <h1 ref={heading} className={titled ? 'text-label-12 text-text-primary' : 'sr-only'}>
          {view?.title ?? COPY.confirmTitle}
        </h1>
        {view?.intro ? <p className="text-copy-12 text-text-muted-primary">{view.intro}</p> : null}
      </div>

      {view === null && state.status === 'loading' ? <Loading words={COPY.loading} /> : null}
      {view === null && state.status === 'fault' ? <Fault onRetry={retry} /> : null}
      {/* Why it can't be done just now, in the Worker's words (closing is switched off). */}
      {view === null && state.status === 'not_found' ? (
        <p role="status" data-close-refused="" className="text-copy-14 text-text-primary">
          {state.message}
        </p>
      ) : null}

      {view?.kind === 'blocked' && view.rows.length > 0 ? <Blockers rows={view.rows} /> : null}

      {view?.kind === 'confirm' ? (
        <>
          {changed ? (
            <p role="alert" data-close-changed="" className="text-copy-12 text-text-error">
              {changed}
            </p>
          ) : null}
          {view.happens.length > 0 ? <CloseParts parts={view.happens} /> : null}
          <section aria-labelledby={keepId} data-close-keep="" className="flex w-full flex-col gap-16">
            <h2 id={keepId} className="text-label-12 text-text-primary">
              {COPY.whatWeKeep}
            </h2>
            <p className="text-copy-14 text-text-primary">{view.keep}</p>
          </section>
          {coding ? (
            <form key="code" ref={form} noValidate aria-labelledby={confirmId} data-close-form="code" onSubmit={(event) => void onClose(event)} className="flex w-full flex-col gap-16">
              <h2 id={confirmId} className="text-label-12 text-text-primary">
                {COPY.confirm}
              </h2>
              <div className="flex flex-col gap-8">
                <CodeInput
                  label={COPY.code}
                  value={code}
                  onValue={(typed) => {
                    setCode(typed)
                    setCodeWords(null)
                  }}
                  invalid={codeWords !== null}
                  {...(codeWords ? { describedBy: codeWordsId } : {})}
                />
                {/* W92z2 (the W92z audit's M-a11y 3): in the page before its words; empty, it takes no room. */}
                <div aria-live="assertive" className={THERE_WHEN_EMPTY}>
                  {codeWords ? (
                    <p id={codeWordsId} data-close-code-error="" className="text-copy-12 text-text-error">
                      {codeWords}
                    </p>
                  ) : null}
                </div>
              </div>
              <div data-close-sent="" className="flex flex-wrap items-start justify-between gap-8">
                <p className="min-w-0 text-copy-12 [overflow-wrap:anywhere] text-text-primary">{COPY.sentTo(view.email)}</p>
                {/* "Code sent" stands where Resend code was for 6 seconds, read out as it comes. */}
                <span aria-live="polite" className="flex">
                  {resent && press.busy !== SEND ? (
                    <span className="text-copy-12 text-text-muted-primary">{COPY.resent}</span>
                  ) : (
                    <PressLink plain onPress={() => void sendCode()} busy={press.busy === SEND} unavailable={press.othersBusy(SEND)}>
                      {COPY.resend}
                    </PressLink>
                  )}
                </span>
              </div>
              <p className="text-copy-12 text-text-muted-primary">{COPY.cannotUndo}</p>
              {pressError}
              <div data-close-buttons="" className="flex flex-wrap gap-8">
                <Button type="submit" loading={press.busy === CLOSE} ring disabled={press.othersBusy(CLOSE)}>
                  {COPY.closeMyAccount}
                </Button>
                {keep}
              </div>
            </form>
          ) : (
            <form key="confirm" ref={form} noValidate aria-labelledby={confirmId} data-close-form="confirm" onSubmit={(event) => void onSendCode(event)} className="flex w-full flex-col gap-16">
              <h2 id={confirmId} className="text-label-12 text-text-primary">
                {COPY.confirm}
              </h2>
              {view.tick !== null ? (
                <Checkbox
                  checked={ticked}
                  onChange={(now) => {
                    setTicked(now)
                    setTickMissing(false)
                  }}
                  error={tickMissing ? COPY.tickFirst : null}
                >
                  {view.tick}
                </Checkbox>
              ) : null}
              <p className="text-copy-12 [overflow-wrap:anywhere] text-text-muted-primary">{COPY.willEmailCode(view.email)}</p>
              {pressError}
              <div data-close-buttons="" className="flex flex-wrap gap-8">
                <Button type="submit" loading={press.busy === SEND} ring>
                  {COPY.sendCode}
                </Button>
                {keep}
              </div>
            </form>
          )}
          <BusyNote busy={working} words={press.busy === CLOSE ? COPY.closing : coding ? COPY.sendingNewCode : COPY.sendingCode} />
        </>
      ) : null}
    </div>
  )
}
