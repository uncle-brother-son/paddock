import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { linkHref } from '@/lib/sanity/links'
import { reads } from '@/lib/sanity/read'
import answers from '@/lib/sanity/sample-answers.json'
import { contentPageSchema, linkSchema, siteSettingsSchema, type Link } from '@/lib/sanity/schemas'

import { CONTACT_SUBJECT_CHOICES, goesToContactPage } from '../../../studio/lib/checks'
import { WEBHOOK_FIELDS } from '../../scripts/check-fast-level.mjs'

import { CONTACT_PAGE_ID, contactSubjectFrom, CONTACT_SUBJECTS, contactSubjectLabel } from './subjects'

// Brief W102: the subject a link to the Contact page carries, from the Studio to the form; the Contact Form module; and
// Site settings' two new fields. The page with the links and the module is Sanity's own answer, made by its query engine
// over the documents in briefs/W102-logs/tools/gen-page-samples.mjs (staff app repo).

const WEB = path.resolve(__dirname, '../..')
const source = (file: string) => readFileSync(path.join(WEB, file), 'utf8')
const studioFile = (file: string) => readFileSync(path.join(WEB, '../studio', file), 'utf8')

const toContact = (subject?: string): Link => ({ destination: 'page', document: { type: 'contentPage', slug: 'contact', isHome: false, thumbnail: null }, url: null, sectionId: null, ...(subject === undefined ? {} : { subject }) })

describe('the subjects', () => {
  it('are Wayne’s seven, in his order', () => {
    expect(CONTACT_SUBJECTS.map((subject) => subject.label)).toEqual(['General enquiry', 'Bookings', 'Memberships & passes', 'Exclusive hire', 'Events', 'Gift cards & shop', 'Other'])
  })
})

describe('a subject from a link', () => {
  it('one the form has is picked', () => {
    for (const { id, label } of CONTACT_SUBJECTS) expect(contactSubjectLabel(contactSubjectFrom(id))).toBe(label)
  })

  it('one it doesn’t have, or none, picks nothing', () => {
    for (const asked of ['Exclusive hire', 'EXCLUSIVE-HIRE', 'refunds', '', ' ', '__proto__', null, undefined]) expect(contactSubjectFrom(asked), String(asked)).toBeNull()
  })

  it('a link to the Contact page carries its subject in its address', () => {
    expect(linkHref(toContact('exclusive-hire'))).toBe('/contact?subject=exclusive-hire')
    expect(linkHref(toContact('memberships-passes'))).toBe('/contact?subject=memberships-passes')
  })

  it('a link with none, or one the form doesn’t have, is the page’s plain address', () => {
    expect(linkHref(toContact())).toBe('/contact')
    expect(linkHref(toContact('refunds'))).toBe('/contact')
    expect(linkHref(toContact('a&b=c'))).toBe('/contact')
  })

  it('only a link to a page carries one', () => {
    expect(linkHref({ destination: 'shop', document: null, url: null, sectionId: null, subject: 'bookings' })).toBe('/shop')
    // A page that isn't published yet: hidden, as any link to it.
    expect(linkHref({ ...toContact('bookings'), document: null })).toBeNull()
  })
})

describe('what Sanity answers', () => {
  const page = contentPageSchema.parse(answers.contentPage)
  const buttonOf = (key: string) => {
    const found = page.modules.find((module) => module.key === key)
    return found?.type === 'textBlock' ? (found.button?.link ?? null) : null
  }

  it('a button to the Contact page brings the subject an editor picked', () => {
    expect(buttonOf('cs1')).toEqual(toContact('exclusive-hire'))
    expect(linkSchema.parse(buttonOf('cs1'))).toEqual(toContact('exclusive-hire'))
  })

  it('one picked before the link was moved to another page is left behind', () => {
    const moved = buttonOf('cs2')
    expect(moved?.document?.slug).toBe('the-experience')
    expect(moved).not.toHaveProperty('subject')
  })

  it('the Contact Form module is a page’s module with its section’s settings and nothing else of its own', () => {
    expect(page.modules.filter((module) => module.type === 'contactForm')).toEqual([
      { type: 'contactForm', key: 'cf1', theme: 'dark', sectionId: 'write-to-us' },
      { type: 'contactForm', key: 'cf2', theme: null, sectionId: null },
    ])
  })

  it('Site settings gives the club’s email and its Maps link', () => {
    const settings = siteSettingsSchema.parse(answers.siteSettings)
    expect([settings.email, settings.mapsLink]).toEqual(['info@example.com', 'https://maps.app.goo.gl/example'])
    expect(reads.siteSettings.query).toMatch(/\n {2}email,\n {2}phone,\n/)
    // Either can still be empty.
    expect(siteSettingsSchema.safeParse({ ...answers.siteSettings, email: null, mapsLink: null }).success).toBe(true)
  })
})

describe('in the Studio', () => {
  const link = studioFile('schemaTypes/objects/linkTo.ts')

  it('a link to the Contact page, and only that one, offers the form’s subjects; picking one is optional', () => {
    expect(link).toMatch(/name: 'contactSubject',\s+title: 'Contact Form Subject',\s+type: 'string',/)
    expect(link).toContain('options: { list: CONTACT_SUBJECT_CHOICES },')
    expect(link).toContain('hidden: ({ parent }) => !goesToContactPage(linkOf(parent)),')
    expect(CONTACT_SUBJECT_CHOICES).toEqual(CONTACT_SUBJECTS.map(({ id, label }) => ({ title: label, value: id })))
    expect(goesToContactPage({ destination: 'page', page: { _ref: CONTACT_PAGE_ID } })).toBe(true)
    expect(goesToContactPage({ destination: 'page', page: { _ref: 'page-home' } })).toBe(false)
    expect(goesToContactPage({ destination: 'shop', page: { _ref: CONTACT_PAGE_ID } })).toBe(false)
    expect(goesToContactPage({ destination: 'page' })).toBe(false)
    expect(goesToContactPage(undefined)).toBe(false)
  })

  it('the query reads the same page’s id', () => {
    expect(reads.contentPage.query).toContain(`destination == "page" && page._ref == "${CONTACT_PAGE_ID}" && defined(contactSubject) => {"subject": contactSubject}`)
  })

  it('the Contact Form module is registered, offered on a page, and has the settings every module has', () => {
    const form = studioFile('schemaTypes/objects/contactForm.ts')
    expect(studioFile('schemaTypes/index.ts')).toMatch(/\n {2}contactForm,\n/)
    expect(studioFile('schemaTypes/fields/pageModules.ts')).toContain("defineArrayMember({ type: 'contactForm' })")
    expect(form).toContain("import { sectionFields, sectionFieldset } from '../fields/sectionSettings'")
    expect(form).toContain('fieldsets: [sectionFieldset],')
    expect(form).toMatch(/fields: \[\.\.\.sectionFields\(\)\],/)
    // The Worker's catalogue webhook reads nothing of it, or of Site settings.
    expect(Object.keys(WEBHOOK_FIELDS)).not.toContain('contactForm')
    expect(Object.keys(WEBHOOK_FIELDS)).not.toContain('siteSettings')
  })

  it('Site settings has an Email and an optional Maps link, beside the address and the phone', () => {
    const settings = studioFile('schemaTypes/siteSettings.ts')
    expect(settings).toMatch(/name: 'email',\s+title: 'Email',\s+type: 'string',\s+group: 'contact',/)
    expect(settings).toContain('validation: (rule) => rule.email(),')
    expect(settings).toMatch(/name: 'mapsLink',\s+title: 'Maps Link',\s+type: 'url',\s+group: 'contact',/)
    expect(settings).toContain("validation: (rule) => rule.uri({ scheme: ['https'] }),")
  })
})

describe('on the page', () => {
  it('the module is drawn with Site settings’ email, phone and address; the subject is read on the page, so the page stays one kept page', () => {
    const modules = source('components/modules/PageModules.tsx')
    expect(modules).toContain("case 'contactForm':\n      return [{ key, kind: 'contactForm', section: sectionSettings(module) }]")
    expect(modules).toContain('return <ContactFormModule key={one.key} {...one.section} />')
    expect(source('components/modules/ContactFormModule.tsx')).toContain('contactInfo(await readSiteSettings())')
    const form = source('components/modules/content/ContactForm.tsx')
    expect(form).toContain('contactSubjectFrom(useSearchParams().get(CONTACT_SUBJECT_PARAM))')
    expect(form).toMatch(/<Suspense fallback=\{null\}>\s+<SubjectFromLink /)
    expect(source('app/[slug]/page.tsx')).not.toContain('searchParams')
  })
})
