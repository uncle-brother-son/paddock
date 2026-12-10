import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { TYPED_TEXT } from '@/components/ui/form-controls/typed-text'

// WQ252 (Wayne, 10 Dec): the words of anything typed into are 16px under 768px wide, because a phone (iOS Safari) zooms
// the page in on a field with smaller ones, and leaves it zoomed. The stories measure each field on a phone; this reads
// the code, so a field added later can't be missed: every raw field of the site is in one of the files below, each with
// the size. Use one of them (components/ui/form-controls/) rather than a raw <input>.

const WEB = path.resolve(__dirname, '../..')

const files = (folder: string): string[] =>
  readdirSync(path.join(WEB, folder), { withFileTypes: true }).flatMap((entry) => {
    const at = `${folder}/${entry.name}`
    if (entry.isDirectory()) return files(at)
    return entry.name.endsWith('.tsx') && !entry.name.endsWith('.stories.tsx') ? [at] : []
  })

/** Each raw field as written, from its "<input", "<textarea" or "<select" to the end of that tag. */
const fieldsOf = (source: string): string[] => source.match(/^\s*<(?:input|textarea|select)\b[\s\S]*?(?:\/>|>$)/gm) ?? []

/** A field nothing is typed into: a choice or a tick. */
const ticked = (field: string): boolean => /type="(?:radio|checkbox)"/.test(field)

const raw = [...files('app'), ...files('components')].flatMap((file) => {
  const source = readFileSync(path.join(WEB, file), 'utf8')
  return fieldsOf(source)
    .filter((field) => !ticked(field))
    .map((field) => ({ file, field, source }))
})

describe('WQ252: what is typed is 16px under 768px wide, everywhere on the site', () => {
  it('the style every typed field shares: Copy 14, and 16px under 768px', () => {
    expect(TYPED_TEXT.split(' ')).toEqual(['text-copy-14', '[text-box-trim:none]', 'max-md:text-16'])
  })

  it('every raw field that is typed into is one of the shared form controls, each with the size', () => {
    const typed = raw.filter(({ field }) => !field.trim().startsWith('<select'))
    expect(typed.map(({ file }) => file).sort()).toEqual([
      'components/ui/form-controls/CodeInput.tsx',
      // TextInput and TextArea.
      'components/ui/form-controls/Field.tsx',
      'components/ui/form-controls/Field.tsx',
      'components/ui/form-controls/InputWithSubmit.tsx',
      'components/ui/form-controls/PriceStepper.tsx',
    ])
    for (const { file, source } of typed) expect(/\$\{TYPED_TEXT\}|max-md:text-16/.test(source), file).toBe(true)
  })

  it('a real <select> is 16px at every width (it lies unseen over the words drawn)', () => {
    const selects = raw.filter(({ field }) => field.trim().startsWith('<select'))
    expect(selects.map(({ file }) => file).sort()).toEqual(['components/shop/ShopSelect.tsx', 'components/ui/form-controls/Select.tsx'])
    for (const { file, field } of selects) expect(field, file).toContain('text-copy-16')
  })

  it('the boxes Stripe’s card fields stand in have it too: Stripe is handed the size its box has', () => {
    for (const file of ['components/modules/checkout/PaymentMethods.tsx', 'components/modules/checkout/StripeCardField.tsx']) expect(readFileSync(path.join(WEB, file), 'utf8'), file).toContain('${TYPED_TEXT}')
  })
})
