'use client'

import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'

import { isCheckoutPath } from '@/lib/routes/checkout'

/**
 * W90a: the footer for the page it is under. The root layout draws one frame round every page, so both footers are
 * drawn on the server and this picks by the address: the checkout's on the checkout's own pages, the site's anywhere
 * else (lib/routes/checkout.ts). `forced`: a story's or a test's own pick.
 */
export function FooterForPage({ global, checkout, forced }: { global: ReactNode; checkout: ReactNode; forced?: 'global' | 'checkout' }) {
  const pathname = usePathname()
  const which = forced ?? (isCheckoutPath(pathname) ? 'checkout' : 'global')
  return <>{which === 'checkout' ? checkout : global}</>
}
