'use client'

import { Fragment, useEffect, useId, useRef, useState } from 'react'

import { DetailRow } from '@/components/components/cards/DetailRow'
import { useAccount } from '@/components/frame/useAccount'
import { BigButton, BigSecondaryButton } from '@/components/ui/buttons/Button'
import { Radio } from '@/components/ui/form-controls/Radio'
import { Toggle } from '@/components/ui/form-controls/Toggle'
import { THERE_WHEN_EMPTY } from '@/components/ui/said'
import { BusyNote } from '@/components/ui/Spinner'
import type { PlanBilling, PlanChangeOutput, PlanChangeQuote } from '@/contracts/plan-change'
import {
  changedPlanQuoteOf,
  PLAN_OTHER_CARD,
  PLAN_PRESS_AGAIN,
  planChoicesView,
  planConfirmView,
  type PlanChangeCalls,
  type PlanChangeConfirm,
  type PlanChoice,
  type PlanChoices,
} from '@/lib/account/plan-change'
import { ACCOUNT_MEMBERSHIP_COPY, ACCOUNT_PLAN_CHANGE_COPY as WORDS } from '@/lib/account/words'
import type { AccountWrite } from '@/lib/account/writes'

import { ChangePopup, type ChangePopupParts } from './ChangePopup'
import { loginToken, useAccountPress } from './useAccountPress'

type PlanChangeProps = {
  open: boolean
  membershipId: string
  /** A member from Wix whose payment day has come with no card (lib/account/plan-change.ts, `firstPaymentDueOf`). */
  firstPaymentDue: boolean
  calls: PlanChangeCalls
  /** The login's token; a story gives its own. */
  token?: (() => Promise<string | null>) | undefined
  onClose: () => void
  /** The change was made, or scheduled: the page closes the popup, says so and reads the memberships again. */
  onChanged: (done: PlanChangeOutput) => void
  /** Add card, or Update card: the page closes this popup and opens the card's. */
  onCard: () => void
  /** The membership may not be as the page shows it: the page reads it again. */
  onStale: () => void
}

/**
 * - `asking`: the plans being read;
 * - `choose`: the plans;
 * - `confirm`: what the one chosen would do;
 * - `refused`: why it can't be changed, in the Worker's words;
 * - `fault`: the plans couldn't be read.
 */
type Step = { kind: 'asking' } | { kind: 'choose' } | { kind: 'confirm'; confirm: PlanChangeConfirm } | { kind: 'refused'; words: string } | { kind: 'fault' }

const BILLINGS = [
  { value: 'monthly', label: ACCOUNT_MEMBERSHIP_COPY.monthly },
  { value: 'yearly', label: ACCOUNT_MEMBERSHIP_COPY.yearly },
] as const

/** The plans at one billing: rows on Surface/Card 2px apart, the list's outer corners rounded (the checkout's ShippingMethod). */
function PlanList({ plans, chosen, onChoose }: { plans: readonly PlanChoice[]; chosen: string | null; onChoose: (key: string) => void }) {
  const name = useId()
  return (
    <div role="radiogroup" aria-label={WORDS.plans} data-plan-change="plans" className="flex flex-col gap-2 overflow-clip rounded-s">
      {plans.map((plan) => (
        <label key={plan.key} className="flex cursor-pointer items-center gap-12 bg-surface-card p-16">
          <Radio name={name} value={plan.key} checked={chosen === plan.key} onChange={() => onChoose(plan.key)} />
          <span className="flex min-w-0 flex-1 flex-col gap-4">
            <span className="text-copy-14 text-text-primary">{plan.name}</span>{' '}
            <span className="text-copy-12 text-text-muted-primary">{plan.info}</span>
          </span>{' '}
          <span className="shrink-0 text-label-12 whitespace-nowrap text-text-primary">{plan.price}</span>
        </label>
      ))}
    </div>
  )
}

function PlanSteps({ open, membershipId, firstPaymentDue, calls, token = loginToken, onClose, onChanged, onCard, onStale, working, onWorking, popup, closeButton }: PlanChangeProps & ChangePopupParts) {
  const account = useAccount()
  const press = useAccountPress(token)
  const [step, setStep] = useState<Step>({ kind: 'asking' })
  const [choices, setChoices] = useState<PlanChoices | null>(null)
  const [billing, setBilling] = useState<PlanBilling>('monthly')
  const [chosen, setChosen] = useState<string | null>(null)
  /** The chosen plan's figures are being read. */
  const [checking, setChecking] = useState(false)
  /** What the last press came to, when the figures stay. */
  const [notice, setNotice] = useState<string | null>(null)
  /** Another card may put it right: Update card is offered. */
  const [otherCard, setOtherCard] = useState(false)
  /** The last press got no answer: it may have gone through, so it is the only one that can be sent. */
  const [unanswered, setUnanswered] = useState(false)
  /** The change is made: nothing more is sent while the popup slides away (a double press whose first is answered at once). */
  const made = useRef(false)

  /** Only the newest read's answer counts (and none once the popup has gone). */
  const asks = useRef(0)
  const ask = async (target: { planId: string; billing: PlanBilling } | null, onAnswer: (result: AccountWrite<PlanChangeQuote>) => void) => {
    const mine = (asks.current += 1)
    const login = await token().catch(() => null)
    const result: AccountWrite<PlanChangeQuote> = login ? await calls.quote(login, target) : { kind: 'signed_out' }
    if (asks.current !== mine) return
    if (result.kind === 'signed_out') {
      // The frame asks again who is signed in, as a read does.
      void account.check()
      return onClose()
    }
    onAnswer(result)
  }

  const refuse = (words: string) => {
    setNotice(null)
    setStep({ kind: 'refused', words })
    onStale()
  }

  const onPlans = (result: AccountWrite<PlanChangeQuote>) => {
    if (result.kind === 'refused') return refuse(result.message)
    if (result.kind !== 'done') return setStep({ kind: 'fault' })
    const view = planChoicesView(result.answer)
    if (view.kind === 'blocked') return refuse(view.words)
    setChoices(view.choices)
    // A yearly member's choices are all yearly.
    if (view.choices.monthly.length === 0) setBilling('yearly')
    setStep({ kind: 'choose' })
  }
  useEffect(() => {
    void ask(null, onPlans)
    return () => {
      asks.current += 1
    }
    // Made afresh at each opening, with the page's calls and token for its life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // What had the focus goes with its step: to Close. Not as the popup opens, when usePopup moves it there.
  const was = useRef(step.kind)
  useEffect(() => {
    if (was.current === step.kind) return
    was.current = step.kind
    if (open && popup.current && !popup.current.contains(document.activeElement)) closeButton.current?.focus({ preventScroll: true })
  }, [open, step.kind, popup, closeButton])

  const shown = choices ? choices[billing] : []
  const choice = shown.find((plan) => plan.key === chosen) ?? null

  const onFigures = (quote: PlanChangeQuote) => {
    const view = planConfirmView(quote, firstPaymentDue)
    if (view.kind === 'blocked') return refuse(view.words)
    setStep({ kind: 'confirm', confirm: view.confirm })
  }
  const askFigures = (target: { planId: string; billing: PlanBilling }, onFault: string) => {
    setChecking(true)
    void ask(target, (result) => {
      setChecking(false)
      if (result.kind === 'done') return onFigures(result.answer)
      if (result.kind === 'refused') return refuse(result.message)
      setNotice(onFault)
    })
  }
  const goOn = () => {
    if (!choice || checking) return
    setNotice(null)
    askFigures({ planId: choice.planId, billing: choice.billing }, WORDS.noFigures)
  }

  const confirm = async ({ sent }: PlanChangeConfirm) => {
    if (working || checking || made.current) return
    setNotice(null)
    setOtherCard(false)
    onWorking(true)
    const result = await press.send(`plan:${membershipId}`, sent, (login, key) => calls.change(login, key, sent)).finally(() => onWorking(false))
    if (result === null) return
    setUnanswered(result.kind === 'no_answer' || result.kind === 'stuck')
    if (result.kind === 'done') {
      made.current = true
      return onChanged(result.answer)
    }
    // The press has already asked the frame who is signed in (useAccountPress).
    if (result.kind === 'signed_out') return onClose()
    if (result.kind !== 'refused') {
      // It may have gone through, so nothing is asked or changed here: the same press again is answered with what the Worker did.
      setNotice(WORDS.noAnswer)
      return onStale()
    }
    if (result.reason === 'figures_changed') {
      const fresh = changedPlanQuoteOf(result)
      if (fresh) onFigures(fresh)
      else askFigures({ planId: sent.planId, billing: sent.billing }, WORDS.noFigures)
      return setNotice(result.message)
    }
    if (result.reason !== null && PLAN_PRESS_AGAIN.has(result.reason)) {
      setOtherCard(PLAN_OTHER_CARD.has(result.reason))
      return setNotice(result.message)
    }
    refuse(result.message)
  }

  const back = () => {
    setNotice(null)
    setOtherCard(false)
    setStep({ kind: 'choose' })
  }

  const said = step.kind === 'refused' ? step.words : step.kind === 'fault' ? WORDS.noPlans : null
  const shownConfirm = step.kind === 'confirm' ? step.confirm : null
  const busy = working || checking || step.kind === 'asking'
  return (
    <div data-plan-change="steps" data-step={step.kind} className="contents">
      {/* There from the opening, so a screen reader reads the words out as they arrive (W92z2, M-a11y 1). Empty, it takes no room. */}
      <p role="status" {...(said ? { 'data-plan-change': step.kind } : {})} className={`${THERE_WHEN_EMPTY} text-copy-14 text-text-primary`}>
        {said}
      </p>

      {step.kind === 'choose' && choices ? (
        <>
          <p data-plan-change="current" className="text-copy-14 text-text-primary">
            {choices.current}
          </p>
          <div className="flex flex-col items-start gap-16">
            {choices.monthly.length > 0 && choices.yearly.length > 0 ? <Toggle label={WORDS.howPaid} name="plan-change-billing" value={billing} options={BILLINGS} onChange={setBilling} /> : null}
            <div className="w-full">
              <PlanList plans={shown} chosen={choice?.key ?? null} onChoose={setChosen} />
            </div>
          </div>
        </>
      ) : null}

      {shownConfirm ? (
        <>
          <ul data-plan-change="summary" className="flex flex-col gap-4 rounded-s bg-surface-card p-16 md:gap-8">
            {shownConfirm.rows.map((row) => (
              <Fragment key={row.key}>
                <DetailRow label={row.label} status={null} value={row.value} wraps />
                {row.note ? (
                  <li data-plan-change="row-note" className="text-copy-12 text-text-muted-primary">
                    {row.note}
                  </li>
                ) : null}
              </Fragment>
            ))}
          </ul>
          {shownConfirm.warning ? (
            <p data-plan-change="warning" className="text-copy-14 text-text-primary">
              {shownConfirm.warning}
            </p>
          ) : null}
          {shownConfirm.notes.length > 0 ? (
            <p data-plan-change="note" className="text-copy-12 text-text-muted-primary">
              {shownConfirm.notes.join(' ')}
            </p>
          ) : null}
        </>
      ) : null}

      {notice || shownConfirm?.needsCard ? (
        <p role="alert" data-plan-change="notice" className="text-copy-12 text-text-error">
          {notice ?? shownConfirm?.needsCard}
        </p>
      ) : null}

      <div data-plan-change="buttons" className="flex flex-col gap-8">
        {step.kind === 'asking' || step.kind === 'choose' ? (
          <BigButton onClick={goOn} disabled={step.kind === 'choose' && !choice} loading={busy} ring>
            {WORDS.goOn}
          </BigButton>
        ) : null}
        {shownConfirm ? (
          shownConfirm.needsCard ? (
            <BigButton onClick={onCard}>{ACCOUNT_MEMBERSHIP_COPY.addCard}</BigButton>
          ) : (
            <BigButton onClick={() => void confirm(shownConfirm)} loading={busy} ring>
              {shownConfirm.button}
            </BigButton>
          )
        ) : null}
        {shownConfirm && otherCard ? (
          <BigSecondaryButton onClick={onCard} disabled={busy}>
            {ACCOUNT_MEMBERSHIP_COPY.updateCard(null)}
          </BigSecondaryButton>
        ) : null}
        {step.kind === 'fault' ? (
          <BigButton
            onClick={() => {
              setStep({ kind: 'asking' })
              void ask(null, onPlans)
            }}
          >
            {WORDS.tryAgain}
          </BigButton>
        ) : null}
        {/* After a press with no answer Back leaves the popup: another plan chosen then would be a second change. */}
        <BigSecondaryButton onClick={shownConfirm && !unanswered ? back : onClose} disabled={working}>
          {shownConfirm && !unanswered ? WORDS.back : WORDS.keepPlan}
        </BigSecondaryButton>
      </div>
      <BusyNote busy={busy} words={working ? WORDS.changing : WORDS.checking} />
    </div>
  )
}

/**
 * W96 (not drawn: Wayne's "from the Membership page's existing parts"): the Change plan popup, in the popup every change
 * stands in (ChangePopup: the Cancel membership popup's layer, shade, header and rules). First the plans: what they have
 * now, Monthly and Yearly (a yearly member has only yearly), and a row for each, as the checkout's shipping rows. Then what
 * the one chosen would do, as the Cancel popup gives its question: the summary; that Peak sessions stop, when they do, in
 * the question's own size; the notes; and one button that says what it does ("Pay £20 and change plan", "Change plan from
 * your next renewal"), with Back to the plans.
 *
 * The press sends back the figures as the Worker gave them (R7): changed since, the Worker refuses, its words over the new
 * ones. Declined, nothing has changed: the figures stay, with Update card. No answer keeps the press's key and is the only
 * press left, so a card is never charged twice. Any other refusal is the Worker's words alone.
 */
export function PlanChangePopup(props: PlanChangeProps) {
  return (
    <ChangePopup open={props.open} title={WORDS.title} onClose={props.onClose}>
      {(parts) => <PlanSteps {...props} {...parts} />}
    </ChangePopup>
  )
}
