import type { FieldLook } from './payment-seam'

// W90b (the brief's item 1): Stripe's card fields are drawn inside Stripe's own frames, which the site's stylesheet
// can't reach. So their look is read from the tokens where they mount and handed to Stripe: the text style of the box
// they sit in (Figma's Input: Copy 14 in Text/Primary), the prompt's colour (Text/Muted Primary), and the site's own
// font file, which Stripe's frame loads by its address. Read from the page as drawn, so it is whatever theme the
// checkout is in.
//
// The font file is served by this site (Next's build names it), so Stripe's frame, on js.stripe.com, may only load it
// because public/_headers lets that one origin read the site's font files. Without it (a local run), Stripe's fields
// fall back to the next family in the list, and nothing else changes.

/** An @font-face rule of the page's own stylesheets: its family, weight and file, as written. */
export type FontFace = { family: string; weight: string; src: string; base: string }

const bare = (name: string): string => name.trim().replace(/^["']|["']$/g, '')

/** The page's @font-face rules (a stylesheet from another origin can't be read, and is left out). */
export function fontFacesOf(page: Document): FontFace[] {
  const faces: FontFace[] = []
  for (const sheet of Array.from(page.styleSheets)) {
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      continue
    }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSFontFaceRule)) continue
      faces.push({ family: bare(rule.style.getPropertyValue('font-family')), weight: rule.style.getPropertyValue('font-weight').trim() || '400', src: rule.style.getPropertyValue('src'), base: sheet.href ?? page.baseURI })
    }
  }
  return faces
}

/**
 * The font file for a text style's first family at its weight, as an absolute address (so another origin's frame can
 * load it). Null: the family is not one of the page's own files (a system font), or no file of that weight.
 */
export function fontSourceFor(fontFamily: string, weight: string, faces: readonly FontFace[]): FieldLook['fontSource'] {
  const family = bare(fontFamily.split(',')[0] ?? '')
  if (family === '') return null
  const face = faces.find((one) => one.family === family && one.weight === weight)
  const file = face ? /url\(\s*(["']?)([^"')]+)\1\s*\)/.exec(face.src)?.[2] : undefined
  if (!face || !file) return null
  try {
    return { family, src: new URL(file, face.base).href, weight }
  } catch {
    return null
  }
}

/** A colour token as the browser has worked it out, where `inside` stands (so it is that theme's). */
function colourOf(inside: HTMLElement, tokenClass: string): string {
  const probe = inside.ownerDocument.createElement('span')
  probe.className = tokenClass
  probe.setAttribute('aria-hidden', 'true')
  inside.appendChild(probe)
  const colour = getComputedStyle(probe).color
  probe.remove()
  return colour
}

/** How Stripe's field is drawn in `box` (the element it mounts in, which carries the field's text style). */
export function fieldLook(box: HTMLElement): FieldLook {
  const style = getComputedStyle(box)
  return {
    fontFamily: style.fontFamily,
    fontSize: style.fontSize,
    fontWeight: style.fontWeight,
    fontVariantNumeric: style.fontVariantNumeric,
    color: colourOf(box, 'text-text-primary'),
    placeholderColor: colourOf(box, 'text-text-muted-primary'),
    fontSource: fontSourceFor(style.fontFamily, style.fontWeight, fontFacesOf(box.ownerDocument)),
  }
}
