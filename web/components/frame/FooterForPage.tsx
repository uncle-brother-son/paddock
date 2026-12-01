'use client'

import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'

import { isCheckoutPath, isDarkPagePath } from '@/lib/routes/checkout'

/**
 * W90a: the footer for the page it is under. The root layout draws one frame round every page, so each footer is
 * drawn on the server and this picks by the address: the checkout's on the checkout itself; W90c: the site's own in
 * Dark under the Dark pages that follow it (an order's confirmation, a guest's waiver: Figma draws their whole frames
 * Dark, footer included); the site's own, in Light, anywhere else (lib/routes/checkout.ts). `forced`: a story's or a
 * test's own pick.
 */
export function FooterForPage({ global, dark, checkout, forced }: { global: ReactNode; dark: ReactNode; checkout: ReactNode; forced?: 'global' | 'dark' | 'checkout' }) {
  const pathname = usePathname()
  const which = forced ?? (isCheckoutPath(pathname) ? 'checkout' : isDarkPagePath(pathname) ? 'dark' : 'global')
  return <>{which === 'checkout' ? checkout : which === 'dark' ? dark : global}</>
}
