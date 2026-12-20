import { readFileSync } from 'node:fs'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { JsonLd } from '@/components/seo/JsonLd'
import answers from '@/lib/sanity/sample-answers.json'
import { blogPostSchema, productSchema, siteSettingsSchema, type SiteSettings } from '@/lib/sanity/schemas'

import { blogPostingData, healthClub, productData, type JsonLdObject } from './structured-data'

// Brief W132, item 1 (WQ481): the data each page gives search engines, from Sanity's own answers: it parses, has its
// fields, and drops a field Sanity has nothing for.

const settings = siteSettingsSchema.parse(answers.siteSettings)
const product = productSchema.parse(answers.product)
const post = blogPostSchema.parse(answers.blogPost)

/** Nothing set but the site's name: what a new Site settings document holds. */
const bare: SiteSettings = { ...settings, defaultSeo: null, address: null, email: null, phone: null, openingHours: [], socialLinks: null }

/** The script as the page has it, and what a search engine reads from it. */
const written = (data: JsonLdObject | null): string => renderToStaticMarkup(JsonLd({ data }))
const read = (data: JsonLdObject | null): unknown => {
  const found = /^<script type="application\/ld\+json">(.*)<\/script>$/.exec(written(data))
  return JSON.parse(found![1]!)
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SANITY_PROJECT_ID', 'project')
  vi.stubEnv('NEXT_PUBLIC_SANITY_DATASET', 'production')
})
afterEach(() => vi.unstubAllEnvs())

describe('the club, on every page', () => {
  it('is a HealthClub with everything Site settings says about it', () => {
    const full = { ...settings, address: { ...settings.address!, line1: 'The Paddock', line2: 'Old Town' }, socialLinks: { tiktok: 'https://tiktok.com/@x', instagram: 'https://instagram.com/x', facebook: 'https://facebook.com/x' } }
    expect(read(healthClub(full))).toEqual({
      '@context': 'https://schema.org',
      '@type': 'HealthClub',
      name: 'The Paddock Wellness Club',
      url: 'https://thepaddockwellnessclub.co.uk',
      telephone: '01422 000000',
      email: 'info@example.com',
      address: { '@type': 'PostalAddress', streetAddress: 'The Paddock, Old Town', addressLocality: 'Hebden Bridge', postalCode: 'HX7 1AA', addressCountry: 'GB' },
      openingHoursSpecification: [{ '@type': 'OpeningHoursSpecification', dayOfWeek: ['Monday', 'Tuesday'], opens: '07:00', closes: '21:00' }],
      image: expect.stringMatching(/^https:\/\/cdn\.sanity\.io\/images\/project\/production\/share-1200x630\.jpg\?.*w=1200&h=630/),
      sameAs: ['https://instagram.com/x', 'https://facebook.com/x', 'https://tiktok.com/@x'],
    })
  })

  it('leaves out whatever Site settings has nothing for, with nothing sent empty', () => {
    expect(read(healthClub(bare))).toEqual({ '@context': 'https://schema.org', '@type': 'HealthClub', name: 'The Paddock Wellness Club', url: 'https://thepaddockwellnessclub.co.uk' })
    expect(healthClub({ ...bare, phone: '  ', email: '', socialLinks: { tiktok: null, instagram: ' ', facebook: null }, address: { line1: null, line2: ' ', town: null, county: 'West Yorkshire', postcode: null } })).toEqual(healthClub(bare))
    // Part of an address is given as it is, with no comma for the missing line.
    expect(healthClub({ ...bare, address: { line1: null, line2: 'Old Town', town: 'Hebden Bridge', county: null, postcode: null } })).toMatchObject({
      address: { '@type': 'PostalAddress', streetAddress: 'Old Town', addressLocality: 'Hebden Bridge', addressCountry: 'GB' },
    })
  })

  it('a row of hours with no day, or a day with no hours, is left out', () => {
    const openingHours = [
      { days: [], opens: '07:00', closes: '21:00' },
      { days: ['Wednesday'], opens: '', closes: '' },
      { days: ['Sunday', 'Saturday', 'Bank Holidays'], opens: '08:00', closes: '18:00' },
    ]
    expect(healthClub({ ...bare, openingHours })!.openingHoursSpecification).toEqual([{ '@type': 'OpeningHoursSpecification', dayOfWeek: ['Sunday', 'Saturday'], opens: '08:00', closes: '18:00' }])
  })

  it('with no Site settings there is no script at all', () => {
    expect(healthClub(null)).toBeNull()
    expect(written(null)).toBe('')
  })
})

describe('a product', () => {
  it('has its name with its colour, words, pictures, the club as its brand, and its offer', () => {
    expect(read(productData({ product, price: '45.00', soldOut: false, settings }))).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: 'Herd Hoodie - Moss',
      description: expect.stringMatching(/^Soft and warm\. See the /),
      // A video's poster stands for it.
      image: [expect.stringContaining('/hero-1600x900.jpg?'), expect.stringContaining('/prod-800x600.jpg?'), expect.stringContaining('/thumb-600x400.jpg?')],
      brand: { '@type': 'Brand', name: 'The Paddock Wellness Club' },
      offers: { '@type': 'Offer', price: '45.00', priceCurrency: 'GBP', availability: 'https://schema.org/InStock', url: 'https://thepaddockwellnessclub.co.uk/shop/herd-hoodie-moss' },
    })
  })

  it('sold out is OutOfStock', () => {
    expect(productData({ product, price: '45.00', soldOut: true, settings }).offers).toMatchObject({ price: '45.00', availability: 'https://schema.org/OutOfStock' })
  })

  it('leaves out what it has none of; only a member can buy it: no offer', () => {
    expect(read(productData({ product: { ...product, colourName: null, description: [], gallery: [] }, price: null, soldOut: false, settings: null }))).toEqual({ '@context': 'https://schema.org', '@type': 'Product', name: 'Herd Hoodie' })
  })
})

describe('a blog post', () => {
  const club = { '@type': 'Organization', name: 'The Paddock Wellness Club', url: 'https://thepaddockwellnessclub.co.uk' }

  it('has its title, excerpt, picture, dates, and the club as its author and publisher', () => {
    expect(read(blogPostingData({ post, settings }))).toEqual({
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: 'More Than Hot & Cold',
      description: 'How a traditional whisking ritual changed my view of sauna culture.',
      image: expect.stringContaining('/tall-900x1600.jpg?'),
      datePublished: '2026-10-25T09:00:00.000Z',
      dateModified: '2026-11-03T10:15:00Z',
      author: club,
      publisher: club,
    })
  })

  it('leaves out what it has none of, and a change made before it was published', () => {
    expect(read(blogPostingData({ post: { ...post, excerpt: null, media: null, updatedAt: '2026-10-20T09:00:00Z' }, settings: null }))).toEqual({
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: 'More Than Hot & Cold',
      datePublished: '2026-10-25T09:00:00.000Z',
    })
  })
})

describe('in the page', () => {
  it('nothing typed in Sanity can close the script', () => {
    const title = 'Hot </script><script>alert(1)</script> & <b>cold</b>'
    const script = written(blogPostingData({ post: { ...post, title }, settings }))
    expect(script.match(/</g)).toHaveLength(2)
    expect(script).toContain('\\u003c/script>')
    expect(read(blogPostingData({ post: { ...post, title }, settings }))).toMatchObject({ headline: title })
  })

  it('the layout draws the club on every page, and the product and post pages their own, after what they draw', () => {
    const source = (file: string) => readFileSync(path.resolve(__dirname, '../..', file), 'utf8')
    const layout = source('app/layout.tsx')
    expect(layout.match(/<ClubJsonLd \/>/g)).toHaveLength(1)
    expect(layout.indexOf('<ClubJsonLd />')).toBeGreaterThan(layout.indexOf('</MotionProviders>'))
    // Main's first child gives the header its colours (app/globals.css), so the data is never first.
    expect(source('app/shop/[slug]/page.tsx')).toMatch(/<ProductPageView [^\n]+\/>\n\s+<JsonLd data=\{productData\(\{ product: page\.product, price: page\.price, soldOut: page\.view\.soldOut, settings \}\)\} \/>/)
    expect(source('app/blog/[slug]/page.tsx')).toMatch(/<PageModules [^\n]+\/>\n\s+<JsonLd data=\{blogPostingData\(\{ post: page, settings \}\)\} \/>/)
  })
})
