import type { ReactNode } from 'react'

import { BothModes } from '@/components/brand/BothModes'

// For the stories of Figma's 03 UI page (W78a; WQ71). Each component has one story for each of Figma's variants, under
// Figma's own name for it ("Type=primary, Big=Yes, State=hover"), drawn in Light and in Dark. A hover variant's story
// sets `globals: { pseudo: 'hover' }` (.storybook/pseudo-states.ts), so it is drawn as under a mouse without one.

/** One variant twice, in Light and in Dark, each on its own Surface/Primary. `width` holds a component that fills what it is in (Figma's own width for it). */
export function InBothModes({ children, width }: { children: ReactNode; width?: string }) {
  return (
    <BothModes>
      <div className={`flex items-start ${width ?? ''}`}>{children}</div>
    </BothModes>
  )
}

/** Every element in the story that matches, one for each mode: Light first, then Dark. */
export const inEachMode = <Found extends Element = HTMLElement>(canvasElement: HTMLElement, selector: string): Found[] =>
  [...canvasElement.querySelectorAll<HTMLElement>('section[data-theme]')].flatMap((mode) => [...mode.querySelectorAll<Found>(selector)])

/**
 * The colour a token's class paints where `beside` stands (so in its mode), as the browser reports it: what a
 * component's own colour is compared with. `painted(button, 'bg-surface-card-selected')` is Surface/Card Selected there.
 *
 * Never call it inside `waitFor`: it puts an element into the page and takes it out again, `waitFor` looks again on
 * every change to the page, and a check that fails the first time then goes round for ever with no error. Read the
 * colour first, then wait for the component to reach it.
 */
export function painted(beside: Element, className: string, property: 'backgroundColor' | 'color' = 'backgroundColor'): string {
  const probe = document.createElement('span')
  probe.className = className
  probe.hidden = true
  beside.parentElement?.append(probe)
  const colour = getComputedStyle(probe)[property]
  probe.remove()
  return colour
}

/** A colour that paints nothing, as the browser reports it. */
export const CLEAR = 'rgba(0, 0, 0, 0)'

/**
 * An element's font as `document.fonts.check` and `document.fonts.load` take it: its style, weight, size and family.
 * Not `getComputedStyle(element).font`: since W92x (WQ217) every element has `font-variant-numeric: lining-nums
 * proportional-nums` from <body>, which the `font` shorthand can't say, so the browser reports it as '' (and
 * `document.fonts.check('')` throws "Could not resolve '' as a font").
 */
export function fontOf(element: Element): string {
  const style = getComputedStyle(element)
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
}

/**
 * WQ252: the fields of a page a phone would zoom in on as they take focus: those typed into, or chosen from, with words
 * under 16px. None, on a phone: `expect(zoomedInto(canvasElement)).toEqual([])`.
 */
export const zoomedInto = (page: HTMLElement): string[] =>
  [...page.querySelectorAll<HTMLElement>('input:not([type="radio"], [type="checkbox"]), textarea, select')].flatMap((field) => {
    const size = getComputedStyle(field).fontSize
    return Number.parseFloat(size) < 16 ? [`${field.getAttribute('aria-label') ?? field.getAttribute('placeholder') ?? field.id}: ${size}`] : []
  })

/**
 * W92y (WQ218): the room either side of a link in running text, against a plain space of those words. `before`: from
 * the last letter before the link to the link's own box; `after`: from the link's box to the first letter after it;
 * `space`: the width of the space before the link. A link reading as running text has each the width of the space.
 */
export function roomBesideLink(link: Element): { space: number; before: number; after: number } {
  const [previous, next] = [link.previousSibling, link.nextSibling]
  if (!(previous instanceof Text) || !(next instanceof Text)) throw new Error('the link has no words either side of it')
  const rectOf = (text: Text, start: number) => {
    const range = document.createRange()
    range.setStart(text, start)
    range.setEnd(text, start + 1)
    return range.getBoundingClientRect()
  }
  const lastLetter = previous.data.trimEnd().length - 1
  const firstLetter = next.data.length - next.data.trimStart().length
  const linkBox = link.getBoundingClientRect()
  return {
    space: rectOf(previous, lastLetter + 1).width,
    before: linkBox.left - rectOf(previous, lastLetter).right,
    after: rectOf(next, firstLetter).left - linkBox.right,
  }
}
