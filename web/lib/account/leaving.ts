// W85: Log out on an account page goes home first: the page must not ask for a sign-in on its way out
// (components/account/AccountShell.tsx). W93c (W93a noticed 1): the booking panel's Log out (AccountBar) is over the
// page, not in it, so the page's "leaving" is kept here, where both can reach it: the account page that is drawn says
// so, and a Log out asks it. Nothing is imported here.

/** The account page that is drawn, and whether a Log out has sent it on its way out; null on any other page. */
let page: { leaving: boolean } | null = null

/**
 * An account page is drawn (AccountShell, for as long as it is on the page); gives back the way to say it has gone.
 * A page newly drawn is not leaving, whatever the one before it was.
 */
export function accountPageDrawn(): () => void {
  const drawn = { leaving: false }
  page = drawn
  return () => {
    if (page === drawn) page = null
  }
}

/**
 * Asked by a Log out before the session ends. On an account page: true, and the page is leaving from now on, so it
 * asks for no sign-in when no one is signed in; whoever asked takes the visitor home. On any other page: false, and
 * the visitor stays where they are.
 */
export function leaveAccountPage(): boolean {
  if (!page) return false
  page.leaving = true
  return true
}

/** Whether the account page that is drawn is on its way out at Log out. */
export const accountPageLeaving = (): boolean => page?.leaving === true
