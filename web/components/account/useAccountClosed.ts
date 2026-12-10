'use client'

import { createContext, useContext } from 'react'

import type { ClosedView } from '@/lib/account/close'

/**
 * W92o: the account has closed: what its last page says ("Your account is closed", Figma 1067:8329), handed by Close my
 * account (AccountClose.tsx) to AccountShell. The page that was pressed can't show it itself: the shell draws a page only
 * for a signed-in customer, and the close signs them out. With no shell round it (a story of the page alone), nothing.
 */
export const AccountClosedContext = createContext<(view: ClosedView) => void>(() => undefined)

/** Called before the sign-out, so the shell shows the last page rather than asking for a sign-in. */
export const useShowClosed = (): ((view: ClosedView) => void) => useContext(AccountClosedContext)
