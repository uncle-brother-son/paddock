import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { isOutsideAddress, leavesTheSite, NEW_TAB_WORDS } from './outside'

// W93a (WQ232): every link to another site opens in a new tab, wherever it comes from; an email address or a phone
// number doesn't. SiteLink is the one place a link is drawn, so the rule is asked there.

const WEB = path.resolve(__dirname, '../..')
const read = (file: string): string => readFileSync(path.join(WEB, file), 'utf8')

describe('an address on another site (WQ232)', () => {
  it.each([
    ['https://www.instagram.com/thepaddock', true],
    ['http://example.com', true],
    ['HTTPS://EXAMPLE.COM/a', true],
    ['//maps.example.com/place', true],
    ['mailto:hello@example.com', false],
    ['tel:+441422000000', false],
    ['/shop', false],
    ['/book', false],
    ['#memberships', false],
    ['/info/terms#refunds', false],
    ['', false],
    // An address that only names http further in is a page of the site.
    ['/shop/https-mug', false],
    ['/go?to=https://example.com', false],
  ] as const)('%s: %s', (href, outside) => {
    expect(isOutsideAddress(href)).toBe(outside)
  })

  it("an email address and a phone number leave the site too (a plain <a>, never Next's <Link>), in the same tab", () => {
    expect(['https://example.com', '//example.com', 'mailto:hello@example.com', 'tel:+441422000000', 'MAILTO:a@b.c'].map(leavesTheSite)).toEqual([true, true, true, true, true])
    expect(['/shop', '#memberships', '/account', ''].map(leavesTheSite)).toEqual([false, false, false, false])
  })
})

describe('SiteLink (WQ232)', () => {
  const link = read('components/ui/SiteLink.tsx')

  it('opens another site in a new tab by itself, with noopener noreferrer; newTab is only for a page of the site', () => {
    expect(link).toContain('const opensTab = newTab || isOutsideAddress(href)')
    expect(link).toContain("const tab = opensTab ? { target: '_blank', rel: 'noopener noreferrer' } : {}")
    // No caller can set either by hand: the one rule decides.
    expect(link).toContain("Omit<ComponentPropsWithoutRef<'a'>, 'href' | 'target' | 'rel'>")
    expect(link.match(/_blank/g)).toHaveLength(1)
  })

  it('says so to a screen reader in the link’s own name, on each of the three links it draws', () => {
    expect(NEW_TAB_WORDS).toBe('(opens in a new tab)')
    expect(link).toContain('const heard = opensTab ? <span className="sr-only"> {NEW_TAB_WORDS}</span> : null')
    expect(link.match(/\{children\}\n\s+\{heard\}/g)).toHaveLength(3)
  })

  it('an email address or a phone number is a plain <a> and Next’s <Link> is for the site’s own pages', () => {
    expect(link).toMatch(/if \(leavesTheSite\(href\)\) \{\s+return \(\s+<a href=\{href\} onClick=\{onClick\} \{\.\.\.tab\} \{\.\.\.rest\}>/)
  })

  it('no other file opens a tab by hand', () => {
    for (const file of ['components/ui/TextLink.tsx', 'components/frame/Footer.tsx', 'components/frame/Menu.tsx', 'components/ui/RichText.tsx']) expect(read(file)).not.toMatch(/target=|_blank/)
  })
})
