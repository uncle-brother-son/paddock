'use client'

import { usePathname, useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { useAccount } from '@/components/frame/useAccount'
import { Grid } from '@/components/layout/Grid'
import { AccountNav } from '@/components/modules/account/AccountNav'
import type { ClosedView } from '@/lib/account/close'
import { accountPageDrawn, accountPageLeaving, leaveAccountPage } from '@/lib/account/leaving'
import { ACCOUNT_ADDRESS, isReceiptPage, SECTION_PAGES, sectionOf } from '@/lib/account/sections'
import { signIn } from '@/lib/frame/sign-in'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'
import type { Me } from '@/lib/sign-in/account'

import { AccountClosed } from './AccountClosed'
import { AccountClosedContext } from './useAccountClosed'

/**
 * The account's layout (W85; Figma "Account — Dashboard (Sparse)", 1231:27378; on a phone 1231:28363): the
 * AccountNav in the grid's first 5 columns and the page from the 7th to the 21st, 160px under the top of the page
 * (WQ209: level with the info pages' title, components/info/InfoPageView.tsx; Figma's account frames draw 153, the
 * header's 73px and 80) and 120px above the footer; on a phone the menu's Select 73px under the top (W92e4, WQ208: the
 * header's 57px and Figma's 16, as the info pages' Select; it was 80), then the page 32px under it. Who is signed in is
 * the frame's (`useAccount()`, W85a's who am I):
 * - signed out (or a login that hasn't finished Create your account): the sign-in popup opens over the page and, once
 *   signed in, the page asked for is shown (docs/url-map.md, Redirects); closing it without signing in goes home;
 * - a section this customer can't see, or an address that is no section: /account (url-map, Redirects). W140 (WQ520):
 *   who is signed in is learned once a visit and at each sign-in, so a section had since then (the first booking, paid at
 *   the checkout a moment ago, which the Dashboard already shows) isn't in it yet: for a page of a section it hasn't
 *   got, who is signed in is asked again, once for that page, and the page is sent to /account only if the new answer
 *   hasn't got its section either. Until it has answered, the empty page is drawn;
 * - Log out: home, and the session on this device ends. W93c: the booking panel's Log out (AccountBar), pressed over
 *   an account page, is the same: home first, so no sign-in is asked for over the page being left.
 * Until it is known who is signed in, only the empty page is drawn.
 *
 * W92e3 (WQ207): the menu stays, as the info pages' does (components/info/InfoPageView.tsx). From 768px it stays in its
 * column as the page scrolls: sticky where it rests, 160px down (WQ209), so it never moves. From one account page to
 * another (a section, a list to one of its items and back) it stays where it is, on a phone the section Select too,
 * while the rest of the page fades out and the new one fades in (MENU_PAGES in lib/motion/page-transition.ts, and
 * app/globals.css).
 *
 * W92o: an account just closed (Close my account, AccountClose.tsx) is shown its last page (AccountClosed), with no menu,
 * in place of the page that was pressed, and no sign-in is asked for. It stays until the customer goes to another page,
 * or someone signs in here again.
 *
 * W94a (WQ255): a membership payment's receipt (`isReceiptPage`) is drawn on its own, with no menu and none of the grid,
 * as the order's receipt is (it draws its own page), so that only the receipt prints. Who may see it is as for any page of
 * its section; from another account page the menu leaves with the page (lib/motion/page-transition.ts: no menu on the new
 * page).
 */
export function AccountShell({ children }: { children: ReactNode }) {
  const { state, check, logOut } = useAccount()
  const pathname = usePathname()
  const router = useRouter()
  // Logging out goes home first: the account's page must not ask for a sign-in on its way out. W93c: the page's
  // "leaving" is kept where the booking panel's Log out (AccountBar) can say it too (lib/account/leaving.ts): this
  // page says it is drawn, before the effect below first asks.
  useEffect(() => accountPageDrawn(), [])

  const section = sectionOf(pathname)
  const sections = state.status === 'signed_in' ? state.me.sections : null
  const seen = section !== null && sections !== null && sections.includes(section)

  const me = state.status === 'signed_in' ? state.me : null
  const [closed, setClosed] = useState<{ at: string; me: Me | null; view: ClosedView } | null>(null)
  const showClosed = useCallback((view: ClosedView) => setClosed({ at: pathname, me, view }), [pathname, me])
  const lastPage = closed !== null && closed.at === pathname && (me === null || me === closed.me) ? closed.view : null
  // Not this page's any more: forgotten (state adjusted as the page is drawn: React's way for a change of what it is given).
  if (closed !== null && lastPage === null) setClosed(null)
  const hasClosed = lastPage !== null

  // W140: the page who is signed in was last asked again for (noted as it is asked), and the page its answer came for.
  const askedFor = useRef<string | null>(null)
  const [answeredFor, setAnsweredFor] = useState<string | null>(null)

  useEffect(() => {
    if (hasClosed || accountPageLeaving()) return
    if (state.status === 'signed_out' || state.status === 'needs_details') {
      signIn({ next: pathname, onGiveUp: () => router.replace('/', { transitionTypes: PAGE_TRANSITION_TYPES }) })
    } else if (sections !== null && !seen && pathname !== ACCOUNT_ADDRESS) {
      if (section !== null && askedFor.current !== pathname) {
        askedFor.current = pathname
        // The answer is the frame's own (it draws the page, or the menu, with it): this notes only that it has come.
        void check().finally(() => setAnsweredFor(pathname))
      } else if (section === null || answeredFor === pathname) {
        router.replace(ACCOUNT_ADDRESS, { transitionTypes: PAGE_TRANSITION_TYPES })
      }
    }
  }, [hasClosed, state.status, sections, seen, section, pathname, router, check, answeredFor])

  const onLogOut = async () => {
    leaveAccountPage()
    router.push('/', { transitionTypes: PAGE_TRANSITION_TYPES })
    await logOut()
  }

  if (lastPage === null && sections !== null && seen && section !== null && isReceiptPage(pathname)) {
    return (
      <AccountClosedContext value={showClosed}>
        <div data-account="page" data-section={section} className="flex flex-1 flex-col">
          {children}
        </div>
      </AccountClosedContext>
    )
  }

  return (
    <AccountClosedContext value={showClosed}>
      <Grid as="section" data-account="shell" className="flex-1 content-start items-start gap-y-32 pt-[73px] pb-120 md:pt-160">
        {lastPage !== null ? (
          <AccountClosed view={lastPage} />
        ) : sections !== null && seen && section !== null ? (
          <>
            <div className="col-span-full md:sticky md:top-160 md:col-span-5">
              <AccountNav sections={sections} active={section} onLogOut={() => void onLogOut()} />
            </div>
            <div data-account="page" data-section={section} className="col-span-full md:col-span-15 md:col-start-7">
              {children}
            </div>
          </>
        ) : (
          // The page's name for a screen reader while it waits (signing in, or being sent to /account).
          <h1 className="sr-only">{section ? SECTION_PAGES[section].label : SECTION_PAGES.dashboard.label}</h1>
        )}
      </Grid>
    </AccountClosedContext>
  )
}
