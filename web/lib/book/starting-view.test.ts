import { createElement, type ComponentProps, type MouseEvent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FramePanelsContext, type FramePanels } from '@/components/frame/useFramePanels'
import { SiteLink } from '@/components/ui/SiteLink'

// Brief W132, item 3 (WQ481): pressing a link to the booking panel asks for it on the link's own view. Next's <Link> is a
// stand-in that keeps what it was given, so the press is the real one. What the panel then does is held by the stories
// (components/frame/FramePanelsHost.stories.tsx, components/modules/booking/BookingPanel.stories.tsx).

const drawn = vi.hoisted(() => ({ press: null as null | ((event: object) => void) }))
vi.mock('next/link', () => ({
  default: ({ href, onClick, children }: { href: string; onClick: (event: object) => void; children: ComponentProps<'a'>['children'] }) => {
    drawn.press = onClick
    return createElement('a', { href }, children)
  },
}))

const open = vi.fn<FramePanels['open']>(() => true)
const pressed = (href: string, event: Partial<MouseEvent> = {}) => {
  renderToStaticMarkup(createElement(FramePanelsContext, { value: { open, bagItems: 0 } as unknown as FramePanels }, createElement(SiteLink, { href }, 'Book')))
  const preventDefault = vi.fn()
  drawn.press!({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false, preventDefault, ...event })
  return { asked: open.mock.calls, followed: preventDefault.mock.calls.length === 0 }
}

beforeEach(() => open.mockClear())

describe('a link to the booking panel', () => {
  it('with view=private asks for the Private view; with none, or one the site does not know, for Public', () => {
    expect(pressed('/book?view=private')).toEqual({ asked: [['book', 'private']], followed: false })
    open.mockClear()
    expect(pressed('/book')).toEqual({ asked: [['book', 'public']], followed: false })
    open.mockClear()
    expect(pressed('/book?view=everything')).toEqual({ asked: [['book', 'public']], followed: false })
    open.mockClear()
    // The address typed in full is the same page (W93c).
    expect(pressed('https://www.thepaddockwellnessclub.co.uk/book?view=private')).toEqual({ asked: [['book', 'private']], followed: false })
  })

  it('a press meant for a new tab is followed, to the address that says the view', () => {
    expect(pressed('/book?view=private', { metaKey: true })).toEqual({ asked: [], followed: true })
  })
})
