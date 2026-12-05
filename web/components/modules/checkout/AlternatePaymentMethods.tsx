'use client'

import { Checkbox } from '@/components/ui/form-controls/Checkbox'
import { PriceStepper } from '@/components/ui/form-controls/PriceStepper'
import type { BagCheckoutAnswer } from '@/contracts/bag'
import { fieldIdOf } from '@/lib/checkout/check'
import { amountFor, stepperPounds, stepperWords } from '@/lib/checkout/store-credit'
import { CHECKOUT_COPY as COPY } from '@/lib/checkout/words'
import { pounds } from '@/lib/shop/money'

type CreditRow = NonNullable<BagCheckoutAnswer['credits']['membership']>

export type AlternatePaymentMethodsProps = {
  /** The Worker's rows (`checkout.credits`, `checkout.storeCredit`): each shows only when it isn't null (W89b). */
  credits: BagCheckoutAnswer['credits']
  storeCredit: BagCheckoutAnswer['storeCredit']
  /** WQ129: the ticks, "use these" (ticked at first). */
  allowed: { membership: boolean; sessionPass: boolean; addOns: boolean }
  onAllowed: (change: Partial<{ membership: boolean; sessionPass: boolean; addOns: boolean }>) => void
  /** Store credit, unticked at first; ticked, the amount sent (the Worker's most at first). */
  storeCreditOn: boolean
  storeCreditAmount: string
  onStoreCredit: (on: boolean, amount: string) => void
  storeCreditError?: string | null
}

/**
 * Figma "AlternatePaymentMethods" (05 Modules > Checkout, 1157:18172): a wrapped Checkbox a kind of credit, 8px apart,
 * each with its Note at the right. Store Credit ("£12 available"): ticked, Figma's PriceStepper between the words and
 * the note (PaymentSection says what remains to pay beneath). WQ129: one tick a kind the customer
 * has (Membership credit, Session pass, Add-on credit), ticked at first; the Worker still chooses which sessions and
 * which membership or pass; each note says what this order uses and what is left after it, from the quote.
 * W90a2 (lead's call): a kind the customer has that covers nothing in this order (a Core pass beside only Peak
 * sessions) is drawn disabled and empty, as Figma draws its Session pass; an unticked one stays as it is, so it can be
 * ticked again. W90a3: "covers nothing" is the Worker's `covers` (this kind alone would cover nothing here), never
 * "uses none in this answer": a pass beside a membership that took the place would take it the moment the membership
 * is unticked, so it is drawn ticked and can be unticked (Wayne, 30 Nov: unticking both kinds left his place on a
 * pass that was drawn as if unticked).
 */
export function AlternatePaymentMethods({ credits, storeCredit, allowed, onAllowed, storeCreditOn, storeCreditAmount, onStoreCredit, storeCreditError = null }: AlternatePaymentMethodsProps) {
  const row = (key: 'membership' | 'sessionPass' | 'addOns', words: string, credit: CreditRow | null, monthly: boolean) => {
    if (!credit) return null
    const coversNothing = allowed[key] && !credit.covers
    return (
      <Checkbox
        key={key}
        wrapped
        checked={allowed[key] && !coversNothing}
        disabled={coversNothing}
        onChange={(on) => onAllowed({ [key]: on })}
        note={COPY.creditUsed(credit.used, credit.left, credit.of, monthly, credit.bonus ?? 0)}
      >
        {words}
      </Checkbox>
    )
  }
  const most = storeCredit?.most ?? '0.00'
  const top = stepperPounds(most)
  return (
    <div data-checkout-credits="" className="flex flex-col gap-8">
      {storeCredit ? (
        <>
          <Checkbox
            wrapped
            checked={storeCreditOn}
            onChange={(on) => onStoreCredit(on, most)}
            note={COPY.storeCreditAvailable(pounds(storeCredit.available))}
            error={storeCreditError}
            inputId={fieldIdOf('storeCredit')}
            beside={
              storeCreditOn && top > 0 ? (
                <PriceStepper
                  label={COPY.storeCreditAmount}
                  value={Math.min(stepperPounds(storeCreditAmount), top)}
                  min={1}
                  max={top}
                  shown={stepperWords(storeCreditAmount)}
                  onChange={(chosen) => onStoreCredit(true, amountFor(chosen, most))}
                />
              ) : null
            }
          >
            {COPY.storeCredit}
          </Checkbox>
        </>
      ) : null}
      {row('sessionPass', COPY.sessionPass, credits.sessionPass, false)}
      {row('membership', COPY.membershipCredit, credits.membership, true)}
      {row('addOns', COPY.addOnCredit, credits.addOns, true)}
    </div>
  )
}
