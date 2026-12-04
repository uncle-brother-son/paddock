'use client'

import { EmptyState } from '@/components/components/feedback/EmptyState'
import { ButtonLabel, SMALL_PRIMARY_BUTTON } from '@/components/ui/buttons/Button'
import { SiteLink } from '@/components/ui/SiteLink'
import { StatusTag } from '@/components/ui/tags/StatusTag'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { passCard, storeCreditRows, type PassCardView } from '@/lib/account/orders'
import { ACCOUNT_MONEY_COPY as COPY } from '@/lib/account/words'
import { pounds } from '@/lib/shop/money'

import { Fault, Loading } from './account-parts'
import { useAccountRead } from './useAccountRead'

type ReadProps = {
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
}

/**
 * A PassCard (Figma Passes 1089:15849, a frame of its own there): on Surface/Card with 4px corners and 16px all round,
 * its words at the left and its StatusTag at the right, 16px apart, the tag level with the top. Active: the name in
 * Label 12 Text/Primary, 16px on which sessions it is for (Copy 12 Text/Primary), 16px on "Bought … - Expires …" (Copy
 * 12 Text/Muted Primary). Used up: the name and "Used up …" both in Text/Muted Primary, 16px apart.
 */
function PassCard({ card }: { card: PassCardView }) {
  return (
    <article data-pass-card={card.done ? 'done' : 'active'} className="flex items-start gap-16 rounded-s bg-surface-card p-16">
      <div className="flex min-w-0 flex-1 flex-col items-start gap-16">
        <h2 className={`text-label-12 ${card.done ? 'text-text-muted-primary' : 'text-text-primary'}`}>{card.title}</h2>
        {card.body ? <p className="text-copy-12 text-text-primary">{card.body}</p> : null}
        {card.note ? <p className="text-copy-12 text-text-muted-primary">{card.note}</p> : null}
      </div>
      <StatusTag className="shrink-0">{card.tag}</StatusTag>
    </article>
  )
}

/**
 * The account's Passes (W92b; Figma 1089:15849, on a phone 1090:16226), inside AccountShell, a column 16px apart: the
 * heading "Session passes" in Label 12, the PassList (a PassCard for each pass, 8px apart: the ones still to use first,
 * soonest to expire first, then the used up and the expired), and Buy a pass (Button Type=primary), which goes to the
 * Session Passes cards (`buyAddress`: the page that holds them; not drawn while no page does). Not drawn: no passes (an
 * EmptyState), an expired pass with sessions left, and the read's states.
 */
export function AccountPasses({ token, buyAddress, ask = ACCOUNT_ASKS.passes }: ReadProps & { buyAddress: string | null; ask?: AccountAsks['passes'] }) {
  const { state, retry } = useAccountRead(ask, 'passes', token)
  const cards = state.status === 'answer' ? state.answer.passes.map(passCard) : null
  return (
    <div data-account-list="passes" className="flex flex-col items-start gap-16">
      <h1 className="text-label-12 text-text-primary">{COPY.passesTitle}</h1>

      {state.status === 'loading' ? <Loading words={COPY.loadingPasses} /> : null}
      {state.status === 'fault' || state.status === 'not_found' ? <Fault onRetry={retry} /> : null}

      {cards && cards.length > 0 ? (
        <ul data-pass-list="" className="flex w-full flex-col gap-8">
          {cards.map((card) => (
            <li key={card.key}>
              <PassCard card={card} />
            </li>
          ))}
        </ul>
      ) : null}
      {cards && cards.length === 0 ? <EmptyState title={COPY.noPasses} body={COPY.passesShowHere} /> : null}
      {cards && buyAddress ? (
        <SiteLink href={buyAddress} className={SMALL_PRIMARY_BUTTON}>
          <ButtonLabel>{COPY.buyAPass}</ButtonLabel>
        </SiteLink>
      ) : null}
    </div>
  )
}

/**
 * The account's Store credit (W92b; Figma 1062:7815, on a phone 1089:15605), inside AccountShell, a column 16px apart:
 * the heading "Store credit" in Label 12; the Balance card (on Surface/Card with 4px corners and 16px all round,
 * "Balance" in Label 12, 16px on the balance in H1); the History card (the same, "History", 16px on its items, newest
 * first); and "Store credit can be used at checkout." in Copy 12 Text/Muted Primary.
 *
 * A HistoryItem is the card's own width (a container query at 560px, between a phone's 326 and the page's 849): wide,
 * a row of two halves 8px apart (what it was | the day, and the amount at the right), the items 8px apart; narrow,
 * what it was over the day and the amount, 8px apart, the items 16px apart. All Copy 12 Text/Primary. Not drawn: no
 * history (the card is left out), and the read's states.
 */
export function AccountStoreCredit({ token, ask = ACCOUNT_ASKS.storeCredit }: ReadProps & { ask?: AccountAsks['storeCredit'] }) {
  const { state, retry } = useAccountRead(ask, 'store-credit', token)
  const answer = state.status === 'answer' ? state.answer : null
  const rows = answer ? storeCreditRows(answer.movements) : []
  return (
    <div data-account-money="store-credit" className="flex flex-col items-start gap-16">
      <h1 className="text-label-12 text-text-primary">{COPY.storeCreditTitle}</h1>

      {state.status === 'loading' ? <Loading words={COPY.loadingStoreCredit} /> : null}
      {state.status === 'fault' || state.status === 'not_found' ? <Fault onRetry={retry} /> : null}

      {answer ? (
        <>
          <section aria-labelledby="store-credit-balance" data-store-credit-card="balance" className="flex w-full flex-col items-start gap-16 rounded-s bg-surface-card p-16">
            <h2 id="store-credit-balance" className="text-label-12 text-text-primary">
              {COPY.balance}
            </h2>
            <p className="text-h1 text-text-primary">{pounds(answer.balance)}</p>
          </section>
          {rows.length > 0 ? (
            <section aria-labelledby="store-credit-history" data-store-credit-card="history" className="@container flex w-full flex-col items-start gap-16 rounded-s bg-surface-card p-16">
              <h2 id="store-credit-history" className="text-label-12 text-text-primary">
                {COPY.history}
              </h2>
              <ul className="flex w-full flex-col gap-16 @min-[560px]:gap-8">
                {rows.map((row) => (
                  <li key={row.key} data-history-item="" className="flex flex-col gap-8 @min-[560px]:flex-row">
                    <span className="text-copy-12 text-text-primary @min-[560px]:min-w-0 @min-[560px]:flex-1">{row.words}</span>
                    <span className="flex items-start gap-8 @min-[560px]:min-w-0 @min-[560px]:flex-1">
                      <time dateTime={row.day} className="min-w-0 flex-1 text-copy-12 text-text-primary">
                        {row.on}
                      </time>
                      <span className="shrink-0 text-copy-12 whitespace-nowrap text-text-primary">{row.amount}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <p className="text-copy-12 text-text-muted-primary">{COPY.canBeUsed}</p>
        </>
      ) : null}
    </div>
  )
}
