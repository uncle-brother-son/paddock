import type { ReactNode } from 'react'

import type { BookAddOn, SessionPictures } from '@/lib/book/book'
import type { FrameContent } from '@/lib/frame/content'

import { Analytics } from '@/components/analytics/Analytics'

import { CookieBanner } from './CookieBanner'
import { Footer } from './Footer'
import { FooterForPage } from './FooterForPage'
import { FramePanelsHost } from './FramePanelsHost'
import { Header } from './Header'
import { HeaderLogo } from './HeaderLogo'
import { PageTransition } from './PageTransition'
import { SignInHost } from './SignInHost'
import { SkipLink } from './SkipLink'

export type FrameVariant = 'global' | 'checkout'

/** No session type's picture: a frame drawn without them (a story's), where a session's line has the plain box. */
const NO_BOOK_PICTURES: SessionPictures = {}

/**
 * What every page sits in (W73): "Skip to content", the header with its menu, <main id="main"> and the footer.
 * `main` takes focus from the skip link (tabindex -1: by script only, never in the Tab order). A page whose first
 * section sets a mode (`data-theme` on main's first child, as a dark hero does) gives the header that mode.
 *
 * W73b: main and the footer are what changes from page to page, so the two together are what the page transition
 * moves; the header stays where it is.
 *
 * W77: round them all is FramePanelsHost, which draws the booking panel over the page and gives every link to /book the
 * way to open it. `bookAddOns` are the panel's add-ons, read with the frame's own content (lib/book/read.ts), and
 * (W90d4, WQ183) `bookPictures` the session types' pictures, by their Sanity document ids.
 *
 * W85: round that, SignInHost: who is signed in, for the whole frame (`useAccount()`), and the sign-in popup, drawn
 * after the booking panel so it can open over it.
 */
export function FrameShell({
  variant = 'global',
  content,
  bookAddOns = [],
  bookPictures = NO_BOOK_PICTURES,
  children,
}: {
  variant?: FrameVariant
  content: FrameContent
  bookAddOns?: readonly BookAddOn[]
  bookPictures?: SessionPictures
  children: ReactNode
}) {
  return (
    <SignInHost legalPages={content.legalPages}>
      <FramePanelsHost bookAddOns={bookAddOns} bookPictures={bookPictures}>
        {/* W106: before the page, so a page's view is sent before anything the page itself sends. */}
        <Analytics />
        <SkipLink />
        {/* W106: the cookie banner, over the page and (W111) every popup; second for the Tab key, after "Skip to content". */}
        <CookieBanner privacyHref={content.legalPages.privacy} theme={content.cookieBannerTheme} />
        <Header variant={variant} logo={<HeaderLogo animated={variant === 'global'} />} menuLinks={content.menuLinks} stays={content.headerStays} />
        <PageTransition>
          <main id="main" tabIndex={-1} data-behind-popups="" className="flex flex-1 flex-col outline-none">
            {children}
          </main>
          {/* W90a: the checkout's footer (Dark, as drawn) on the checkout's addresses, the site's anywhere else. */}
          <FooterForPage
            {...(variant === 'checkout' ? { forced: 'checkout' as const } : {})}
            global={<Footer content={content.footer} />}
            // W90c: the same footer in Dark, under an order's confirmation and a guest's waiver.
            dark={<Footer content={content.footer} theme="dark" />}
            // W90c2: and in Fjord, under an info page.
            fjord={<Footer content={content.footer} theme="fjord" />}
            checkout={<Footer variant="checkout" theme="dark" content={content.footer} />}
          />
        </PageTransition>
      </FramePanelsHost>
    </SignInHost>
  )
}
