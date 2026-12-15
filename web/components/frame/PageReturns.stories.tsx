import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { ReactLenis } from 'lenis/react'
import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { expect, waitFor } from 'storybook/test'

import { PageTransitionView } from './PageTransition'

const LONG = '/story-long'
const SHORT = '/story-short'

/** Where the long page is left. */
const PLACE = 2000

/** How long the long page takes to fill in, where a story has it come back empty (an account list being read again). */
const FILLS_IN_AFTER = 500

/**
 * A page five windows tall and one hardly taller than the window, at two addresses, moved between as the site does it: a
 * link's step through history is written just before the page changes, and Back is the browser's own. What happens on
 * arriving is the site's. `smooth` runs Lenis, as the site does for a visitor without reduced motion on. `fillsIn`: the
 * long page comes back with nothing in it, and has its content a moment later.
 */
function LongAndShort({ smooth, fillsIn }: { smooth: boolean; fillsIn: boolean }) {
  const [page, setPage] = useState(LONG)
  const [filled, setFilled] = useState(true)

  useEffect(() => {
    const before = window.location.href
    window.history.replaceState(null, '', LONG)
    let timer = 0
    const arrive = () => {
      const back = window.location.pathname === LONG
      flushSync(() => {
        setPage(window.location.pathname)
        if (fillsIn) setFilled(!back)
      })
      if (fillsIn && back) timer = window.setTimeout(() => setFilled(true), FILLS_IN_AFTER)
    }
    // Inside a view transition, as React does it on the site (the React that Storybook runs starts none of its own).
    const follow = () => void document.startViewTransition(arrive)
    window.addEventListener('popstate', follow)
    // On the site the browser's own restoring (NavigateEvent.scroll()) has moved the window by the time the page reads
    // where it is (briefs/W97-logs in the staff app's repo); in this test browser it does a frame later. Here it does at once.
    const navigation = (window as Window & { navigation?: EventTarget }).navigation
    const restoreAtOnce = (event: Event) => Object.defineProperty(event, 'scroll', { value: () => window.scrollTo(0, window.location.pathname === LONG ? PLACE : 0) })
    navigation?.addEventListener('navigate', restoreAtOnce)
    return () => {
      navigation?.removeEventListener('navigate', restoreAtOnce)
      window.clearTimeout(timer)
      window.removeEventListener('popstate', follow)
      window.history.replaceState(null, '', before)
    }
  }, [fillsIn])

  const leave = () => {
    window.history.pushState(null, '', SHORT)
    flushSync(() => setPage(SHORT))
  }

  return (
    <div className="flex min-h-screen flex-col">
      {smooth ? <ReactLenis root /> : null}
      <PageTransitionView page={page}>
        <main id="main" tabIndex={-1} className="flex flex-1 flex-col outline-none">
          <h1 className="p-16 text-h1">{page === LONG ? 'The long page' : 'The short page'}</h1>
          {page === LONG ? (
            <>
              <button type="button" onClick={leave} className="fixed right-16 bottom-16 rounded-s bg-surface-secondary px-32 py-12 text-text-secondary">
                <span className="text-label-12">To the short page</span>
              </button>
              {filled ? <div data-long="" className="h-[500vh]" /> : null}
            </>
          ) : (
            // A little taller than the window, as the site's shortest pages are: a place can be cut down to its foot.
            <div className="h-screen" />
          )}
        </main>
      </PageTransitionView>
      {/* Taller than the window, as the site's is on a phone: at the foot of a page with nothing in it yet, the footer is
          all there is to see, and the browser keeps it in view as the page grows above it. */}
      <footer className="h-[110vh] shrink-0 bg-surface-secondary" />
    </div>
  )
}

const meta = {
  title: 'Frame/Back to a page',
  component: LongAndShort,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  args: { smooth: true, fillsIn: false },
} satisfies Meta<typeof LongAndShort>

export default meta
type Story = StoryObj<typeof meta>

const at = () => Math.round(window.scrollY)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Canvas = Parameters<NonNullable<Story['play']>>[0]['canvas']

/** Leaves the long page part-way down, stays on the short one until Lenis has learnt its height, and goes Back. */
async function leaveAndGoBack(canvas: Canvas) {
  await waitFor(() => expect(window.location.pathname).toBe(LONG))
  // Lenis learns a page's height a quarter of a second after it changes.
  await wait(400)
  window.scrollTo(0, PLACE)
  await waitFor(() => expect(at()).toBe(PLACE))
  await wait(100)
  canvas.getByRole('button', { name: 'To the short page' }).click()
  await expect(canvas.getByRole('heading', { level: 1, name: 'The short page' })).toBeVisible()
  await expect(at()).toBe(0)
  await wait(400)
  window.history.back()
  await canvas.findByRole('heading', { level: 1, name: 'The long page' })
}

/** The furthest the window can go down the page as it is. */
const most = () => document.documentElement.scrollHeight - window.innerHeight

/**
 * Back to a long page from a short one: the window is where the long page was left, and stays there. (Until W97 Lenis
 * still had the short page's height, and cut the place down to it.)
 */
export const WhereItWasLeft: Story = {
  name: 'Where it was left',
  play: async ({ canvas }) => {
    await leaveAndGoBack(canvas)
    await waitFor(() => expect(at()).toBe(PLACE))
    await wait(400)
    await expect(at()).toBe(PLACE)
  },
}

/** A page that comes back with nothing in it yet and fills in afterwards: the window goes to the place once it can. */
export const FillsInAfterwards: Story = {
  name: 'A page that fills in afterwards',
  args: { fillsIn: true },
  play: async ({ canvas, canvasElement }) => {
    await leaveAndGoBack(canvas)
    await expect([canvasElement.querySelector('[data-long]'), most() < PLACE]).toEqual([null, true])
    await waitFor(() => expect(canvasElement.querySelector('[data-long]')).not.toBeNull())
    await waitFor(() => expect(at()).toBe(PLACE))
    await wait(400)
    await expect(at()).toBe(PLACE)
  },
}

/** The same with reduced motion, where Lenis is not running. */
export const FillsInReducedMotion: Story = {
  ...FillsInAfterwards,
  name: 'A page that fills in afterwards, reduced motion',
  args: { fillsIn: true, smooth: false },
}

/**
 * The visitor scrolls before the page has filled in: the window is theirs, and the site doesn't take them to the place
 * they left. (The browser still keeps what they are looking at in view.)
 */
export const TakenOver: Story = {
  name: 'The visitor scrolls meanwhile',
  args: { fillsIn: true },
  play: async ({ canvas, canvasElement }) => {
    await leaveAndGoBack(canvas)
    await expect(canvasElement.querySelector('[data-long]')).toBeNull()
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true, cancelable: true }))
    await waitFor(() => expect(canvasElement.querySelector('[data-long]')).not.toBeNull())
    await wait(400)
    await expect(Math.abs(at() - PLACE)).toBeGreaterThan(200)
  },
}
