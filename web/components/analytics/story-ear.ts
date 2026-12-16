import { hearAnalytics } from '@/lib/analytics/ga'
import { choose, consentStore } from '@/lib/consent/consent'

// W106: for stories only. What the page would send Google Analytics, kept here instead, by the same rules (nothing
// without the visitor's yes, and nothing that isn't in lib/analytics/events.ts). Nothing of Google's is loaded.

export type Heard = { name: string } & Record<string, unknown>
let heard: Heard[] = []

/** A story's `beforeEach`: a visitor who allows performance cookies (or, with false, doesn't). What it returns tidies up. */
export function listenToAnalytics(performance = true): () => void {
  heard = []
  choose({ performance, advertising: false })
  hearAnalytics((name, params) => heard.push({ name, ...params }))
  return () => {
    hearAnalytics(null)
    consentStore.setState({ choice: null, view: 'shut', from: 'banner' })
  }
}

/** The events sent so far, oldest first, without the address each one carries; `name`: only that one. */
export const heardEvents = (name?: string): Heard[] =>
  heard.filter((one) => !name || one.name === name).map((one) => Object.fromEntries(Object.entries(one).filter(([key]) => key !== 'page_location' && key !== 'page_referrer')) as Heard)

/** Only their names, in order. */
export const heardNames = (): string[] => heard.map((one) => one.name)

/** Everything sent, as text: for saying what is nowhere in it. */
export const heardText = (): string => JSON.stringify(heard)
