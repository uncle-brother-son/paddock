import { readFileSync } from 'node:fs'
import { glob } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { addressName, linkAbout, saysNothing } from './link-name'

// Brief W132, item 2 (WQ481): a link whose words alone don't say where it goes tells a screen reader what it is about.
// That the words seen are unchanged, and each link's name holds its subject, is held by the components' own stories.

const web = path.resolve(__dirname, '../..')

describe('a link with words that say nothing on their own', () => {
  it('is one of the stock phrases, whatever its capitals, and the mark or arrow it ends in', () => {
    for (const words of ['Find out more', 'More info', 'Read more', 'Learn more', 'Discover more', 'FIND OUT MORE', ' Read  more ', 'Read more…', 'Find out more →', 'More info.', 'Click here', 'View all']) expect(saysNothing(words), words).toBe(true)
  })

  it('any other words are its name, and nothing is added', () => {
    for (const words of ['Book Your Experience', 'Book a Private Session', 'Contact us', 'Shop all', 'All Events', 'Find out more about us', 'View memberships', '']) {
      expect(saysNothing(words), words).toBe(false)
      expect(linkAbout(words, 'Our Facilities', '/the-experience')).toBeNull()
    }
  })

  it('is about the nearest name it has, or the page it goes to', () => {
    expect(linkAbout('Find out more', 'Our Facilities', '/the-experience')).toBe('Our Facilities')
    expect(linkAbout('Read more', ' Muck In ', '/blog/muck-in')).toBe('Muck In')
    expect(linkAbout('Find out more', null, '/the-experience')).toBe('the experience')
    expect(linkAbout('Find out more', '  ', '/the-experience')).toBe('the experience')
  })

  it('every address has a name to be called by', () => {
    const names = {
      '/': 'the club',
      '/shop': 'the shop',
      '/shop?category=merch': 'the shop',
      '/shop/gift-card': 'the gift card',
      '/events': 'our events',
      '/book': 'booking',
      '/book?view=private': 'booking',
      '/the-experience': 'the experience',
      '/the-experience/': 'the experience',
      '/blog/slow-weekends': 'slow weekends',
      '#our-facilities': 'our facilities',
      '/about#our-story': 'our story',
      'https://www.thepaddockwellnessclub.co.uk/shop': 'the shop',
      'https://www.example.com/a/b?c=d': 'example.com',
      'mailto:hello@example.com?subject=Hi': 'hello@example.com',
      'tel:01422000000': '01422000000',
    }
    for (const [href, name] of Object.entries(names)) expect(addressName(href), href).toBe(name)
  })
})

describe('where it is drawn', () => {
  it('in one place, after the link\'s words and before what says it opens in a new tab', () => {
    const link = readFileSync(path.join(web, 'components/ui/SiteLink.tsx'), 'utf8')
    expect(link).toContain('{about ? <span className="sr-only"> about {about}</span> : null}')
    expect(link.indexOf('about {about}')).toBeLessThan(link.indexOf('> {NEW_TAB_WORDS}</span>'))
    // Each of the four ways a link is drawn has it, after its children.
    expect(link.match(/\{children\}\n\s+\{heard\}/g)).toHaveLength(4)
  })

  it('W134: and so is every link in an editor\'s text: an info page\'s, and a module\'s large text', () => {
    const drawn = { 'components/ui/RichText.tsx': 'about={aboutAt(block.children, index, mark, href)}', 'components/modules/content/ModuleParts.tsx': 'about={linkAbout(part.text, null, part.href)}' }
    for (const [file, about] of Object.entries(drawn)) {
      const links = readFileSync(path.join(web, file), 'utf8').match(/<TextLink\b[^\n]*/g) ?? []
      expect(links.length, file).toBeGreaterThan(0)
      for (const link of links) expect(link, file).toContain(about)
    }
  })

  it('every button an editor gives its words is asked whether they say anything', async () => {
    const unasked: string[] = []
    for await (const file of glob('components/**/*.tsx', { cwd: web })) {
      if (file.endsWith('.stories.tsx')) continue
      const source = readFileSync(path.join(web, file), 'utf8')
      if (/<(SiteLink|FrameLink)\b[^>]*href=\{button\.href\}/.test(source) && !source.includes('about={linkAbout(')) unasked.push(file)
    }
    expect(unasked).toEqual([])
  })
})
