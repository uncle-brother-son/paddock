import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { reads } from '@/lib/sanity/read'
import answers from '@/lib/sanity/sample-answers.json'
import { navigationSchema, siteSettingsSchema } from '@/lib/sanity/schemas'

import { frameContent } from './content'

// Brief W107, item 1 (WQ328): "Keep the header on screen" in Site Settings, and what sticks under a header that stays.

const WEB = path.resolve(__dirname, '../..')
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8')
/** The code alone: no comment says what a class does. */
const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')

describe('Keep the header on screen, read from Site settings', () => {
  const navigation = navigationSchema.parse(answers.navigation)
  const settings = siteSettingsSchema.parse(answers.siteSettings)

  it('is off when nobody has touched the switch: the sample has no such field', () => {
    expect(reads.siteSettings.query).toContain('"keepHeader": coalesce(keepHeader, false)')
    expect(settings.keepHeader).toBe(false)
    expect(frameContent(settings, navigation, '2026').headerStays).toBe(false)
  })

  it('is what an editor chose', () => {
    expect(frameContent({ ...settings, keepHeader: true }, navigation, '2026').headerStays).toBe(true)
    expect(frameContent({ ...settings, keepHeader: false }, navigation, '2026').headerStays).toBe(false)
  })

  it('is off when Site settings is not there or could not be read', () => {
    expect(frameContent(null, navigation, '2026').headerStays).toBe(false)
  })

  it('the frame gives it to the header on every page, the checkout too', () => {
    expect(code('components/frame/FrameShell.tsx')).toMatch(/<Header variant=\{variant\}[^\n]* stays=\{content\.headerStays\} \/>/)
  })
})

describe('in the Studio', () => {
  it('a switch in the Site group, off at first, that says what each side does', () => {
    const source = readFileSync(path.join(WEB, '../studio/schemaTypes/siteSettings.ts'), 'utf8')
    const field = /defineField\(\{\s*name: 'keepHeader',[\s\S]*?\n {4}\}\),/.exec(source)?.[0] ?? ''
    expect(field).toContain("title: 'Keep the header on screen',")
    expect(field).toContain("type: 'boolean',")
    expect(field).toContain("group: 'site',")
    expect(field).toContain('initialValue: false,')
    expect(field).toContain("description: 'On: the header always stays at the top. Off: it slides away as you scroll down and comes back when you scroll up.',")
  })
})

describe('what sticks, under a header that stays', () => {
  const source = (name: string) => code(`components/modules/content/${name}.tsx`)

  it('the room is the header measured, 0 until a header that stays says otherwise', () => {
    expect(read('app/globals.css')).toMatch(/:root \{[^}]*--header-room: 0px;/)
    expect(code('components/frame/Header.tsx')).toContain('setHeaderRoom(')
  })

  it.each([
    // What held at the window's top, or 16px under it, holds as far under the header.
    ['AddOnFeature', 'motion-safe:top-(--header-room)'],
    ['GalleryScroll', 'md:top-(--header-room)'],
    ['ArticleImagePair', 'md:top-[calc(16px+var(--header-room))]'],
    // 80px under the window's top is under Figma's header (73px) already: never less than the header's own height.
    ['TextMediaSticky', 'md:top-[max(80px,var(--header-room))]'],
    ['TextMediaSmoothie', 'md:top-[max(80px,var(--header-room))]'],
    // W116: Address's hours and address are held 275px down (Figma), and never nearer than 24px under the header.
    ['Address', 'md:motion-safe:top-[max(calc(var(--header-room)_+_24px),min(275px,calc(50svh_-_150px)))]'],
  ])('%s', (name, place) => {
    expect(source(name)).toContain(place)
    expect(source(name)).not.toMatch(/sticky (md:|motion-safe:)*top-(0|16|80)\b/)
  })

  it('no module types the header\'s height', () => {
    for (const name of ['Facilities', 'AddOnFeature', 'GalleryScroll', 'ArticleImagePair', 'TextMediaSticky', 'TextMediaSmoothie', 'BackgroundScroll', 'Address', 'AddressMap', 'MembershipFeature']) expect(source(name), name).not.toMatch(/\b(57|73)(px)?\b/)
  })
})
