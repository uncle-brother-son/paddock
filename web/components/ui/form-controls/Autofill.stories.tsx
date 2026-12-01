import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { expect, waitFor } from 'storybook/test'

import { InBothModes, inEachMode } from '@/components/ui/story-kit'

import { CodeInput } from './CodeInput'
import { TextArea, TextInput } from './Field'
import { InputWithSubmit } from './InputWithSubmit'

// Level 3 (Wayne, 28 Nov): a field the browser fills in (autofill) looks as it does typed into, by one rule in
// app/globals.css (`:autofill`, `:-webkit-autofill`). A browser can't be made to autofill from a story, so each field is
// drawn twice: as typed, and "filled in", which is marked `data-autofill-preview`; the site's own autofill rules are
// written out again here to answer to that mark (as .storybook/pseudo-states.ts does for hover), along with a stand-in
// for what the browser paints (Chrome's pale blue and black words, with !important). The site's stylesheet is not
// touched. Drawn in Light and in Dark, each pair should look the same.

const MARK = 'data-autofill-preview'
const MADE = 'data-autofill-copies'

/** What Chrome paints over a filled field (its :-internal-autofill-selected), for the stand-in. */
const BROWSER_PAINT = 'background-color: rgb(232, 240, 254) !important; background-image: none !important; color: rgb(0, 0, 0) !important;'

/** The autofill pseudo-classes as a selector reads them, in whatever form the browser writes it out. */
const AUTOFILL = /:is\(\s*:(?:-webkit-)?autofill(?:\s*,\s*:(?:-webkit-)?autofill)*\s*\)|:(?:-webkit-)?autofill/g

/** The site's autofill rules, keyed to the mark instead, with the browser's paint added to the plain one. */
function copiedRules(): string {
  let css = `[${MARK}] :is(input, textarea, select) { ${BROWSER_PAINT} }\n`
  for (const sheet of document.styleSheets) {
    if (sheet.ownerNode instanceof Element && sheet.ownerNode.hasAttribute(MADE)) continue
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      continue
    }
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule && /autofill/.test(rule.selectorText)) css += `${rule.cssText.replace(AUTOFILL, `:is([${MARK}] *)`)}\n`
    }
  }
  return css
}

/** Writes the copies in once the site's stylesheet is in, and marks on `holder` how many of its rules were found. */
function useAutofillCopies(holder: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    let made = document.head.querySelector<HTMLStyleElement>(`style[${MADE}]`)
    if (!made) {
      made = document.createElement('style')
      made.setAttribute(MADE, '')
      document.head.append(made)
    }
    const css = copiedRules()
    made.textContent = css
    holder.current?.setAttribute('data-autofill-rules', String(css.split('\n').filter((line) => line.includes(`[${MARK}] *`)).length))
  }, [holder])
}

function Pair({ name, children }: { name: string; children: (filled: boolean) => ReactNode }) {
  return (
    <div data-pair={name} className="grid w-full grid-cols-2 gap-16">
      <div data-as="typed">{children(false)}</div>
      <div data-as="filled" {...{ [MARK]: '' }}>
        {children(true)}
      </div>
    </div>
  )
}

const keep = () => {}

function Fields() {
  const holder = useRef<HTMLDivElement>(null)
  useAutofillCopies(holder)
  return (
    <div ref={holder} data-autofill-rules="0" className="flex w-full flex-col gap-24">
      <p className="text-label-12 text-text-muted-primary">Typed · Filled in by the browser</p>
      {/* The sign-in popup's email (InputWithSubmit: the input is see-through inside its box). */}
      <Pair name="sign-in email">{() => <InputWithSubmit label="Email" submitLabel="Send code" type="email" value="bob@gmail.com" onValue={keep} />}</Pair>
      {/* Create your account's fields (Figma Input), one with focus's fill, one wrong. */}
      <Pair name="first name">{() => <TextInput label="First Name" autoComplete="given-name" value="Bob" onValue={keep} />}</Pair>
      <Pair name="mobile">{() => <TextInput label="Mobile (Optional)" type="tel" autoComplete="tel" value="07700 900123" onValue={keep} />}</Pair>
      <Pair name="last name, wrong">{() => <TextInput label="Last Name" value="T" onValue={keep} error="Please enter your last name." />}</Pair>
      {/* W90c: the checkout's fields with the ⓘ at their right, and a field of several lines. */}
      <Pair name="email with its note">{() => <TextInput label="Email" type="email" autoComplete="email" icon="info" value="bob@gmail.com" onValue={keep} />}</Pair>
      <Pair name="message">{() => <TextArea label="Message" value="Happy birthday, Sam." onValue={keep} />}</Pair>
      {/* The footer's newsletter field, on its Surface/Card panel (which sets --field-tint). */}
      <Pair name="newsletter">
        {() => (
          <div className="rounded-s bg-surface-card p-16 [--field-tint:var(--color-surface-card)]">
            <InputWithSubmit label="Enter your email address" submitLabel="Sign up" type="email" value="bob@gmail.com" onValue={keep} />
          </div>
        )}
      </Pair>
      {/* The sign-in code, as the phone's one-time-code fill puts it in. */}
      <Pair name="code">{() => <CodeInput label="Sign-in code" value="482913" onValue={keep} />}</Pair>
    </div>
  )
}

const meta = {
  title: 'UI/Form controls/Autofill',
  parameters: { layout: 'fullscreen' },
  render: () => (
    <InBothModes width="w-[720px] max-w-full">
      <Fields />
    </InBothModes>
  ),
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

/**
 * Each field filled in by the browser looks as it does typed into, in Light and in Dark: its own fill drawn over the
 * browser's paint (three layers: its fill, what it sits on, the theme's Surface/Primary), its words and caret in
 * Text/Primary. The colours themselves are compared pixel by pixel in Chromium and WebKit (W85 Level 3 report).
 */
export const TypedAndFilledIn: Story = {
  name: 'Typed and filled in, in Light and in Dark',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  // axe reads a field's background colour and never its shadow: here that is the stand-in for the browser's paint
  // (pale blue), which the shadow covers. Only the contrast rule is off, for this story: the colours a visitor sees are
  // the typed field's, compared pixel by pixel (the W85 report's Level 3 autofill section).
  parameters: { a11y: { config: { rules: [{ id: 'color-contrast', enabled: false }] } } },
  play: async ({ canvasElement }) => {
    // The site's rules were found and written out for the mark: the plain one, focus, wrong, disabled, the preview's font.
    await waitFor(() => expect(Number(canvasElement.querySelector('[data-autofill-rules]')?.getAttribute('data-autofill-rules'))).toBeGreaterThanOrEqual(5))
    for (const pair of inEachMode(canvasElement, '[data-pair]')) {
      const [typed, filled] = [...pair.querySelectorAll('[data-as]')].map((side) => side.querySelector('input, textarea') as HTMLInputElement | HTMLTextAreaElement)
      const style = getComputedStyle(filled!)
      // The browser's paint is there (the stand-in), and covered: three inset layers over it.
      await expect(style.backgroundColor).toBe('rgb(232, 240, 254)')
      await expect(style.boxShadow.match(/inset/g)).toHaveLength(3)
      // W90c: the browser's paint is kept to the words' own shape, so none of it shows along the rounded corners (it
      // did, as light corners, plainly in Dark: compared pixel by pixel with a real autofill, the W90c report).
      await expect(style.backgroundClip).toBe('text')
      // The words and the caret in the typed field's colour, whatever the browser set its colour to.
      await expect(style.webkitTextFillColor).toBe(getComputedStyle(typed!).color)
      await expect(style.caretColor).toBe(getComputedStyle(typed!).color)
      await expect(style.fontFamily).toBe(getComputedStyle(typed!).fontFamily)
    }
  },
}
