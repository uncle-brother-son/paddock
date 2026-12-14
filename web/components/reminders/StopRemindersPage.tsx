'use client'

import { useEffect, useRef, useState } from 'react'

import { Grid } from '@/components/layout/Grid'
import { useGridColumns } from '@/components/layout/useGridColumns'
import { BigButton } from '@/components/ui/buttons/Button'
import { BusyNote } from '@/components/ui/Spinner'
import { DESKTOP_TOP, NeedHelp, PageIntro, PHONE_TOP, VisitThePaddock } from '@/components/waiver/WaiverPage'
import { takeRemindersLink } from '@/lib/confirmation/link'
import { REMINDERS_STOP_COPY as COPY, stopReminders as stopRemindersAtTheWorker, type StopReminders } from '@/lib/reminders/stop'

export type StopRemindersPageProps = {
  /** The Worker's route (lib/reminders/stop.ts), or a story's own answers. */
  stop?: StopReminders
  /** The link the page was opened with (lib/confirmation/link.ts: read after `#`, taken off the address, kept in the tab), or a story's own. */
  link?: () => string | null
}

type PageState = { status: 'loading' } | { status: 'ask'; link: string; pressing: boolean; fault: boolean } | { status: 'stopped' } | { status: 'no_longer_valid' } | { status: 'off' }

/**
 * Brief W92p (WQ261): a guest's "Don't send me reminders" page, `/reminders/stop#<link>`, opened from the link at the foot
 * of their booking reminder (lib/email/reminder-email.tsx). Figma draws no such page (05 Emails and 02 Designs read 14 Dec
 * 2026): it is built from the nearest drawn one, the guest waiver's "Link no longer valid" (989:6191 / 1031:11942): one
 * Dark section, the intro (eyebrow, title, muted line), the action under it, Need help? in the right column from 768px
 * (last on a phone). Its words are drafts (lib/reminders/stop.ts).
 *
 * Nothing is stopped by opening the page: the guest presses "Don't send me reminders" (a mail scanner that opens links
 * stops nothing). Then: stopped; the link no longer valid (changed, ended, its place gone: the Worker's one answer); the
 * reminders off (nothing to stop); or no answer, which keeps the press to try again with the same link (pressed twice, it
 * answers the same).
 */
export function StopRemindersPage({ stop = stopRemindersAtTheWorker, link: takeLink = takeRemindersLink }: StopRemindersPageProps) {
  const wide = useGridColumns() >= 24
  const [state, setState] = useState<PageState>({ status: 'loading' })
  const heading = useRef<HTMLHeadingElement>(null)
  const pressing = useRef(false)

  useEffect(() => {
    const link = takeLink()
    // Read after the page is drawn: the link is in the address only the browser has.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState(link ? { status: 'ask', link, pressing: false, fault: false } : { status: 'no_longer_valid' })
  }, [takeLink])

  async function onStop(link: string) {
    if (pressing.current) return
    pressing.current = true
    setState({ status: 'ask', link, pressing: true, fault: false })
    const answer = await stop(link)
    pressing.current = false
    if (answer.kind === 'fault') {
      setState({ status: 'ask', link, pressing: false, fault: true })
      return
    }
    setState({ status: answer.state })
    // The page changed under the guest: a screen reader starts at the new words.
    requestAnimationFrame(() => heading.current?.focus())
  }

  if (state.status === 'loading') {
    return (
      <div data-theme="dark" data-reminders="loading" className="flex-1 bg-surface-primary">
        <h1 className="sr-only">{COPY.pageTitle}</h1>
      </div>
    )
  }

  const intro =
    state.status === 'ask'
      ? { title: COPY.ask, note: COPY.askBody }
      : state.status === 'stopped'
        ? { title: COPY.stopped, note: COPY.stoppedBody }
        : state.status === 'off'
          ? { title: COPY.pageTitle, note: COPY.off }
          : { title: COPY.noLongerValid, note: COPY.noLongerValidBody }

  return (
    <div data-theme="dark" data-reminders={state.status} className="flex-1 bg-surface-primary">
      <Grid className={`items-start pb-120 ${wide ? '' : PHONE_TOP}`}>
        <div className={`col-span-6 flex flex-col gap-64 md:col-span-11 md:col-start-3 ${wide ? DESKTOP_TOP : ''}`}>
          <PageIntro eyebrow={COPY.eyebrow} title={intro.title} note={intro.note} heading={heading} />
          {state.status === 'ask' ? (
            <div className="flex flex-col items-start gap-16">
              {state.fault ? (
                <p role="alert" className="text-copy-12 text-text-error">
                  {COPY.fault}
                </p>
              ) : null}
              <BigButton onClick={() => void onStop(state.link)} loading={state.pressing} ring>
                {COPY.stop}
              </BigButton>
              <BusyNote busy={state.pressing} words={COPY.stopping} />
            </div>
          ) : (
            <VisitThePaddock />
          )}
          {wide ? null : <NeedHelp />}
        </div>
        {wide ? (
          <div className={`md:col-span-8 md:col-start-15 ${DESKTOP_TOP}`}>
            <NeedHelp />
          </div>
        ) : null}
      </Grid>
    </div>
  )
}
