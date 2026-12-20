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

/** W132: a link's words as they are seen: without what only a screen reader hears. */
export const seenWords = (link: HTMLElement): string => {
  const copy = link.cloneNode(true) as HTMLElement
  for (const unseen of copy.querySelectorAll('.sr-only')) unseen.remove()
  return copy.textContent ?? ''
}

/**
 * W108: once nothing on an element is fading or moving. It waits for the element's own transitions to end, not for a time: with
 * every story running at once the browser draws about ten frames a second, and a fade then ends well after its time. Never
 * on something that moves for ever.
 */
export async function whenStill(element: Element): Promise<void> {
  for (let running = element.getAnimations(); running.length > 0; running = element.getAnimations()) await Promise.allSettled(running.map((one) => one.finished))
}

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
 * W92z2 (M-a11y 1 to 3): whether an element is there for a screen reader now: in the page and drawn (nothing it stands
 * in is `display: none`, hidden, inert or `aria-hidden`). Words put into an element a screen reader already knows are
 * read out; an element made (or first shown) together with its words is often skipped. So a status element has to be
 * heard BEFORE its words arrive: `heardNow(status)` while it is still empty.
 */
export const heardNow = (element: Element): boolean =>
  element.isConnected && element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible' && element.closest('[inert], [aria-hidden="true"]') === null

/**
 * W92z2 (M-a11y 2): waits for words to arrive in an element a screen reader listens to, and answers them with how the
 * element stood at that moment (`heardNow`): asked straight after the page changed, before anything that runs later
 * (an effect's clean-up) could put it right. Start it before the press whose answer brings the words.
 */
export function whenWordsArrive(element: Element): Promise<{ words: string; heard: boolean }> {
  return new Promise((resolve) => {
    const answer = (): boolean => {
      const words = element.textContent ?? ''
      if (words === '') return false
      resolve({ words, heard: heardNow(element) })
      return true
    }
    const watch = new MutationObserver(() => {
      if (answer()) watch.disconnect()
    })
    watch.observe(element, { childList: true, subtree: true, characterData: true })
  })
}

/**
 * W92z2 (M-a11y 6): what would cut off the keyboard's ring round `field` (2px wide, 2px out: `reach`, 4px each way):
 * each element it stands in that clips or scrolls what passes its edge, where the ring passes it. None: `[]`. The
 * field is first brought into what it scrolls in, so a part scrolled out of sight isn't counted.
 */
export function ringCutOffBy(field: Element, reach = 4): string[] {
  field.scrollIntoView({ block: 'center', behavior: 'instant' })
  const ring = field.getBoundingClientRect()
  const cut: string[] = []
  for (let outer = field.parentElement; outer && outer !== document.body; outer = outer.parentElement) {
    const style = getComputedStyle(outer)
    const [across, down] = [style.overflowX !== 'visible', style.overflowY !== 'visible']
    if (!across && !down) continue
    const edge = outer.getBoundingClientRect()
    const [left, top] = [edge.left + outer.clientLeft, edge.top + outer.clientTop]
    const [right, bottom] = [left + outer.clientWidth, top + outer.clientHeight]
    const passes = (across && (ring.left - reach < left - 0.5 || ring.right + reach > right + 0.5)) || (down && (ring.top - reach < top - 0.5 || ring.bottom + reach > bottom + 0.5))
    if (passes) cut.push((outer.cloneNode(false) as Element).outerHTML.slice(0, 120))
  }
  return cut
}

/**
 * W92z2 (N-screens 5): how a part a screen reader listens to came to speak: its words, and whether the part was already
 * in the page, empty and heard (`heardNow`), before they came (`thereFirst`). A part made together with its words is
 * often not read out. Start it before the press that brings the part, while nothing in the page matches `selector`.
 */
export function whenPartSpeaks(page: HTMLElement, selector: string): Promise<{ words: string; thereFirst: boolean }> {
  return new Promise((resolve) => {
    let thereFirst = false
    const watch = new MutationObserver(() => {
      const part = page.querySelector(selector)
      if (!part) return
      const words = part.textContent ?? ''
      if (words === '') {
        thereFirst = heardNow(part)
        return
      }
      watch.disconnect()
      resolve({ words, thereFirst })
    })
    watch.observe(page, { childList: true, subtree: true, characterData: true })
  })
}

/**
 * W92z2 (the W92z audit's N-screens 5): what a page's toast says to a screen reader. A toast's words are put into one
 * of ToastHost's two always-there elements (components/components/feedback/Toast.tsx): `status`, read in turn (a
 * success, or `info`), or `alert`, read at once (an error). The drawn toast has no role of its own. Waits until that
 * element says something, and gives it:
 * `await expect(await toastSaid(canvasElement)).toHaveTextContent('Details saved')`.
 */
export function toastSaid(page: HTMLElement, tone: 'status' | 'alert' = 'status'): Promise<HTMLElement> {
  const WAITS = 2000
  return new Promise((resolve, reject) => {
    const started = performance.now()
    const look = () => {
      const said = page.querySelector<HTMLElement>(`[data-toast-said="${tone}"]`)
      if (said && said.textContent !== '') return resolve(said)
      if (performance.now() - started > WAITS) {
        const others = [...page.querySelectorAll('[data-toast-said]')].map((one) => `${one.getAttribute('data-toast-said')}: "${one.textContent}"`)
        return reject(new Error(`no toast said anything as "${tone}" (${others.length > 0 ? others.join(', ') : 'the page has no toast host'})`))
      }
      requestAnimationFrame(look)
    }
    look()
  })
}

/** W92z2 (N-screens 5): what a page's toast says now, without waiting: '' when no toast is up (or the page has none). */
export const toastSaysNow = (page: HTMLElement): string => [...page.querySelectorAll('[data-toast-said]')].map((one) => one.textContent).join('')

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

/**
 * W92z2 (N-screens 6): a press's name for a screen reader, from the words drawn on it: a card's dots are said in words
 * ("Update card (••••1234)" is "Update card ending 1234"). Other words are their own name.
 */
export const saidName = (drawn: string): string => drawn.replace(/ \(••••(\d{4})\)/, ' ending $1')

/**
 * W92z2 (M-a11y 6): each field in `part` that is typed into, given the focus in turn: its name, the ring as the
 * browser draws it ("solid 2px 2px"; round its box when the field is drawn with a button inside it), and what would
 * cut that ring off (`ringCutOffBy`: none, `[]`). Call it after a key (Tab): the ring is the keyboard's alone.
 */
export function fieldRings(part: HTMLElement): { field: string; ring: string; cutOffBy: string[] }[] {
  const typedInto = [...part.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')].filter(
    (field) => !field.disabled && !['checkbox', 'radio', 'hidden'].includes(field.type) && getComputedStyle(field).opacity !== '0'
  )
  return typedInto.map((field) => {
    field.focus()
    const drawn = [field, field.parentElement, field.closest('[data-price-stepper]')].find((one) => one && getComputedStyle(one).outlineStyle !== 'none') ?? field
    const style = getComputedStyle(drawn)
    return {
      field: field.getAttribute('aria-label') ?? field.placeholder,
      ring: style.outlineStyle === 'none' ? 'none' : `${style.outlineStyle} ${style.outlineWidth} ${style.outlineOffset}`,
      cutOffBy: ringCutOffBy(drawn),
    }
  })
}
