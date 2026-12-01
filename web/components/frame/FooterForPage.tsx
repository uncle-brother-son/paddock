'use client'

import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'

import { isCheckoutPath, isDarkPagePath } from '@/lib/routes/checkout'
import { isInfoPagePath } from '@/lib/routes/info'

/**
 * W90a: the footer for the page it is under. The root layout draws one frame round every page, so each footer is
 * drawn on the server and this picks by the address: the checkout's on the checkout itself; W90c: the site's own in
 * Dark under the Dark pages that follow it (an order's confirmation, a guest's waiver: Figma draws their whole frames
 * Dark, footer included); W90c2: the site's own in Fjord under an info page (lib/routes/info.ts: Figma draws those
 * frames Fjord, footer included); the site's own, in Light, anywhere else (lib/routes/checkout.ts). `forced`: a
 * story's or a test's own pick.
 */
export function FooterForPage({
  global,
  dark,
  fjord,
  checkout,
  forced,
}: {
  global: ReactNode
  dark: ReactNode
  fjord: ReactNode
  checkout: ReactNode
  forced?: 'global' | 'dark' | 'fjord' | 'checkout'
}) {
  const pathname = usePathname()
  const which = forced ?? (isCheckoutPath(pathname) ? 'checkout' : isDarkPagePath(pathname) ? 'dark' : isInfoPagePath(pathname) ? 'fjord' : 'global')
  return <>{which === 'checkout' ? checkout : which === 'dark' ? dark : which === 'fjord' ? fjord : global}</>
}
