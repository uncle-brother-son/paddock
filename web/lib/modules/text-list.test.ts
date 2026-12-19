import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import answers from '@/lib/sanity/sample-answers.json'
import { contentPageSchema, type PageModule } from '@/lib/sanity/schemas'

import { WEBHOOK_FIELDS } from '../../scripts/check-fast-level.mjs'
import { textBlockContent, textListContent } from './content'

// Brief W119 (WQ408): TextList, the list taken out of TextBlock, and a TextBlock that still has one in Sanity. The page
// sample is Sanity's own answer, made by its query engine (briefs/W119-logs/tools/gen-page-samples.mjs, in the staff app
// repo).

const WEB = path.resolve(__dirname, '../..')
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8')

const modules = contentPageSchema.parse(answers.contentPage).modules
const byKey = <Type extends PageModule['type']>(key: string, type: Type) => {
  const found = modules.find((module) => module.key === key)
  if (!found || found.type !== type) throw new Error(`The sample has no ${type} with the key ${key}.`)
  return found as Extract<PageModule, { type: Type }>
}

describe('TextList', () => {
  it('its text, button, lines, orientation and section settings', () => {
    expect(textListContent(byKey('tl1', 'textList'))).toEqual({
      theme: 'mud',
      sectionId: 'what-is-here',
      text: [
        { key: 'tl1a', text: 'Surrounded by open fields.' },
        { key: 'tl1b', text: 'Every visit feels a little different.' },
      ],
      button: { text: 'Book Your Experience', href: '/book' },
      list: ['Changing facilities', 'On-site parking'],
      orientation: 'right',
    })
  })

  it('each part can be left out, and an empty line is no line; with none chosen the orientation is left; with nothing there is no module', () => {
    expect(textListContent(byKey('tl2', 'textList'))).toMatchObject({ text: [], button: null, list: ['Changing facilities', 'On-site parking'], orientation: 'center' })
    expect(textListContent(byKey('tl3', 'textList'))).toMatchObject({ text: [{ text: 'Only text' }], button: null, list: [], orientation: 'left' })
    expect(textListContent(byKey('tl4', 'textList'))).toBeNull()
    expect(textListContent({ ...byKey('tl4', 'textList'), list: [' '] })).toBeNull()
  })

  it('PageModules draws it with its own component', () => {
    expect(read('components/modules/PageModules.tsx')).toContain('return <TextList key={one.key} {...one.content} />')
  })
})

describe('a TextBlock that still has its list (The Experience, until its block is replaced in Sanity)', () => {
  it('is read as a TextList with its words and its list, the text at the left', () => {
    expect(textListContent(byKey('tb2', 'textList'))).toMatchObject({ text: [{ text: 'The Paddock is more than a sauna.' }], list: ['Changing facilities', 'Showers and toilets'], orientation: 'left' })
  })

  it('a TextBlock without one is a TextBlock, with everything it had and nothing of a list', () => {
    for (const key of ['k1', 'k2', 'k3', 'tb1', 'cs1', 'cs2']) {
      const block = byKey(key, 'textBlock')
      expect(Object.keys(block), key).toEqual(['type', 'key', 'theme', 'sectionId', 'heading', 'text', 'button', 'align', 'buttonStyle'])
      expect(Object.keys(textBlockContent(block)!), key).not.toContain('list')
    }
    expect(read('components/modules/content/TextBlock.tsx')).not.toMatch(/list/i)
  })
})

describe('in the Studio', () => {
  const studioFile = (file: string) => readFileSync(path.join(WEB, '../studio/schemaTypes', file), 'utf8')
  const fieldsOf = (source: string) => [...source.matchAll(/defineField\(\{\s*name: '(\w+)',\s*title: '([^']+)',\s*type: '(\w+)'/g)].map((match) => match.slice(1))

  it('Text and List is registered, offered on a page and a post, and has its fields and the section settings', () => {
    const source = studioFile('objects/textList.ts')
    expect(studioFile('index.ts')).toMatch(/\n {2}textList,\n/)
    expect(studioFile('fields/pageModules.ts')).toContain("defineArrayMember({ type: 'textList' })")
    expect(source).toMatch(/name: 'textList',\s+title: 'Text and List',\s+type: 'object',/)
    expect(fieldsOf(source)).toEqual([
      ['text', 'Text', 'leadText'],
      ['button', 'Button', 'moduleButton'],
      ['list', 'List', 'array'],
      ['orientation', 'Orientation', 'string'],
    ])
    expect(source).toContain("of: [defineArrayMember({ type: 'string' })],")
    expect([...source.matchAll(/\{ title: '(\w+)', value: '(\w+)' \}/g)].map((match) => match.slice(1))).toEqual([['Left', 'left'], ['Right', 'right'], ['Center', 'center']])
    expect(source).toContain("initialValue: 'left',")
    expect(source).toContain('fieldsets: [sectionFieldset],')
    expect(source).toContain('...sectionFields(),')
    expect(source).toMatch(/preview: \{\s+select: \{/)
  })

  it('a Text Block has no list', () => {
    expect(fieldsOf(studioFile('objects/textBlock.ts')).map(([name]) => name)).toEqual(['heading', 'text', 'button', 'alignment', 'buttonStyle'])
  })

  it("webhook safety: the Worker's Sanity webhook doesn't read it", () => {
    expect(Object.keys(WEBHOOK_FIELDS)).not.toContain('textList')
  })
})
