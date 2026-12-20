import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { insideAddress, isOutsideAddress, leavesTheSite, NEW_TAB_WORDS, OWN_HOSTS, ownPage } from './outside'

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

// W93c (W93a noticed 2): an editor can type a link to one of the site's own pages in full. It is that page: the same
// tab, nothing added for a screen reader, Next's <Link>.
describe('a page of this site typed in full (W93c)', () => {
  it('the site’s hosts: the club’s domain with and without www., and the Worker’s own', () => {
    expect(OWN_HOSTS).toEqual(['thepaddockwellnessclub.co.uk', 'www.thepaddockwellnessclub.co.uk', 'paddock.paddock-55d.workers.dev'])
  })

  it.each([
    ['https://thepaddockwellnessclub.co.uk/shop', '/shop'],
    ['https://www.thepaddockwellnessclub.co.uk/shop', '/shop'],
    ['https://paddock.paddock-55d.workers.dev/shop', '/shop'],
    // What it asks and the place it names are kept.
    ['https://www.thepaddockwellnessclub.co.uk/shop/t-shirt?colour=black#sizes', '/shop/t-shirt?colour=black#sizes'],
    ['https://thepaddockwellnessclub.co.uk/info/terms#refunds', '/info/terms#refunds'],
    // The domain alone is the home page.
    ['https://thepaddockwellnessclub.co.uk', '/'],
    ['https://www.thepaddockwellnessclub.co.uk/', '/'],
    ['https://thepaddockwellnessclub.co.uk?from=email', '/?from=email'],
    ['https://thepaddockwellnessclub.co.uk/#memberships', '/#memberships'],
    // However it is typed: capitals, http, no scheme, the scheme's own port.
    ['HTTPS://WWW.ThePaddockWellnessClub.co.uk/Shop', '/Shop'],
    ['http://thepaddockwellnessclub.co.uk/book', '/book'],
    ['//www.thepaddockwellnessclub.co.uk/account', '/account'],
    ['https://thepaddockwellnessclub.co.uk:443/shop', '/shop'],
    // W92j2 (the W92j review's S3): a path's leading slashes (a backslash is read as one) are one `/`, so the page is a
    // path of this site and never an address naming another host (`//shop`, `//evil.example/path`).
    ['https://thepaddockwellnessclub.co.uk//shop', '/shop'],
    ['https://thepaddockwellnessclub.co.uk/\\evil.example/path', '/evil.example/path'],
  ] as const)('%s is %s', (href, page) => {
    expect(ownPage(href)).toBe(page)
    expect(insideAddress(href)).toBe(page)
    expect([isOutsideAddress(href), leavesTheSite(href)]).toEqual([false, false])
  })

  it.each([
    // Another site.
    'https://www.instagram.com/thepaddock',
    '//maps.example.com/place',
    // A look-alike is another site: the club's name as the start of a longer host, before an @, in the path, on
    // another host of the domain or of workers.dev, on a port of its own, with a dot after it.
    'https://thepaddockwellnessclub.co.uk.example.com/shop',
    'https://thepaddockwellnessclub.co.uk@example.com/shop',
    'https://example.com/thepaddockwellnessclub.co.uk/shop',
    'https://example.com/?to=https://thepaddockwellnessclub.co.uk/shop',
    'https://notthepaddockwellnessclub.co.uk/shop',
    'https://shop.thepaddockwellnessclub.co.uk/',
    'https://abc123-paddock.paddock-55d.workers.dev/shop',
    'https://paddock-55d.workers.dev/shop',
    'https://thepaddockwellnessclub.co.uk:8443/shop',
    'https://thepaddockwellnessclub.co.uk./shop',
    // Not an address a browser can read as one with a host: left as it was given.
    'https://',
    'https:thepaddockwellnessclub.co.uk/shop',
  ])('%s is another site, as it was', (href) => {
    expect(ownPage(href)).toBeNull()
    expect(insideAddress(href)).toBe(href)
    expect([isOutsideAddress(href), leavesTheSite(href)]).toEqual([true, true])
  })

  it('an address with no host, an email address and a phone number are as given', () => {
    for (const href of ['/shop', '/book?type=private', '#memberships', '', '/go?to=https://thepaddockwellnessclub.co.uk/shop', 'mailto:info@thepaddockwellnessclub.co.uk', 'tel:+441422000000']) {
      expect(ownPage(href), href).toBeNull()
      expect(insideAddress(href), href).toBe(href)
      expect(isOutsideAddress(href), href).toBe(false)
    }
  })
})

describe('SiteLink (WQ232)', () => {
  const link = read('components/ui/SiteLink.tsx')

  it('opens another site in a new tab by itself, with noopener noreferrer; newTab is only for a page of the site', () => {
    expect(link).toContain('const opensTab = newTab || isOutsideAddress(href)')
    expect(link).toContain("const tab = opensTab ? { target: '_blank', rel: 'noopener noreferrer' } : {}")
    // No caller can set either by hand: the one rule decides.
    expect(link).toContain("Omit<ComponentPropsWithoutRef<'a'>, 'href' | 'target' | 'rel' | 'about'>")
    expect(link.match(/_blank/g)).toHaveLength(1)
  })

  it('says so to a screen reader in the link’s own name, on each of the links it draws', () => {
    expect(NEW_TAB_WORDS).toBe('(opens in a new tab)')
    expect(link).toContain('{opensTab ? <span className="sr-only"> {NEW_TAB_WORDS}</span> : null}')
    // W132: Cookie settings too, which opens no tab, for what a link is about (./link-name.test.ts).
    expect(link.match(/\{children\}\n\s+\{heard\}/g)).toHaveLength(4)
  })

  it('an email address or a phone number is a plain <a> and Next’s <Link> is for the site’s own pages', () => {
    expect(link).toMatch(/if \(leavesTheSite\(href\)\) \{\s+return \(\s+<a href=\{href\} onClick=\{onClick\} \{\.\.\.tab\} \{\.\.\.rest\}>/)
  })

  it('W93c: reads the address it was given as the site follows it, before anything else is asked of it', () => {
    expect(link).toMatch(/export function SiteLink\(\{ href: given, [^)]*\}: SiteLinkProps\) \{\n\s+\/\/[^\n]*\n\s+const href = insideAddress\(given\)\n/)
    // The address as given is read nowhere else: the new tab, the hidden words, the section, the plain <a> and
    // Next's <Link> (with /book's and /account's panels, and the fetch ahead) all read the one made from it.
    expect(link.match(/\bgiven\b/g)).toHaveLength(2)
    expect(link.indexOf('const href = insideAddress(given)')).toBeLessThan(link.indexOf('const opensTab = newTab || isOutsideAddress(href)'))
  })

  it('W92j2 (S3): an own-host address with more than one slash before its path stays on the site, as SiteLink reads it', () => {
    for (const href of ['https://thepaddockwellnessclub.co.uk//shop', 'https://thepaddockwellnessclub.co.uk/\\evil.example/path', 'https://www.thepaddockwellnessclub.co.uk///shop?x=1#top']) {
      expect(isOutsideAddress(insideAddress(href)), href).toBe(false)
      expect(leavesTheSite(insideAddress(href)), href).toBe(false)
    }
  })

  it('no other file opens a tab by hand', () => {
    for (const file of ['components/ui/TextLink.tsx', 'components/frame/Footer.tsx', 'components/frame/Menu.tsx', 'components/ui/RichText.tsx']) expect(read(file)).not.toMatch(/target=|_blank/)
  })
})
