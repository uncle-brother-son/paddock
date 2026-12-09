'use client'

import { useAccount } from '@/components/frame/useAccount'
import { SecondaryButton } from '@/components/ui/buttons/Button'
import { leaveAccountPage } from '@/lib/account/leaving'
import { ACCOUNT_BAR_LOG_IN, loggedInAs } from '@/lib/book/book'
import { signIn } from '@/lib/frame/sign-in'

/**
 * Figma "AccountBar" (04 Components > Booking, 1150:11972), under the booking panel's calendar.
 * - State=Signed out: "Member? Log in to use your credits." with Log in at the right, which goes to the one sign-in
 *   seam: since W85 the sign-in popup, over the booking panel, which is there as it was when the popup closes.
 * - State=Signed in (W93a, WQ233): "Logged in as Wayne" with Log out at the right. Who is signed in is the frame's
 *   (`useAccount()`, as the panel reads it), so the bar changes at once when the visitor signs in or out with the panel
 *   open. Log out is the frame's own, as the account's: the session on this device ends and the site is signed out;
 *   the panel stays as it is.
 * - W93c (W93a noticed 1): over an account page Log out goes home first, as the account's own Log out does, so the
 *   page being left asks for no sign-in (it would open over the account page). The page says it is leaving
 *   (lib/account/leaving.ts, which the account's own Log out says too), and the panel's way out to another page
 *   (`onLeave`, the frame's: Book now's) shuts the panel and takes the visitor home; then the session ends. On any
 *   other page nothing changes: the panel stays as it is. With no way out given (a story of the bar or of the panel
 *   alone) Log out only ends the session.
 *
 * Not drawn: until it is known who is signed in (the page has just loaded), and for a login that hasn't finished
 * Create your account, the bar is the signed-out one (Log in opens the sign-in where that login left off). The button
 * is the same one in both states, so the keyboard's focus stays on it when its words change; the bar's words are said
 * to a screen reader as they change.
 */
export function AccountBar({ onLeave }: { onLeave?: (address: string) => void }) {
  const { state, logOut } = useAccount()
  const me = state.status === 'signed_in' ? state.me : null
  const onLogOut = () => {
    // W93c: over an account page, home first (the page is asked only when there is a way to leave it).
    if (onLeave && leaveAccountPage()) onLeave('/')
    void logOut()
  }
  return (
    <div data-book="account" data-state={me ? 'signed-in' : 'signed-out'} className="flex items-center gap-16 rounded-s bg-surface-card py-8 pr-8 pl-16">
      <p aria-live="polite" className="min-w-0 flex-1 text-copy-12 text-text-primary">
        {me ? loggedInAs(me) : ACCOUNT_BAR_LOG_IN}
      </p>
      {me ? <SecondaryButton onClick={onLogOut}>Log out</SecondaryButton> : <SecondaryButton onClick={() => signIn()}>Log in</SecondaryButton>}
    </div>
  )
}
