import type { ContentPage, PageModule } from '@/lib/sanity/schemas'

/** A content page's own colour (W95b, WQ273; the Studio's Page Colour): Light, the site's own, or Mud. */
export type PageColourName = ContentPage['colour']

/**
 * A page's modules as they are drawn on its colour. On Light they are as the editor made them: each section's Theme
 * colours the page while it is at the middle of the window (WQ87). On a page with a colour of its own (Wayne, 15 Dec:
 * the Smoothies page is Mud throughout) no section has a theme, so each is the page's colour and nothing fades. A
 * HeroMedia is a picture with a mode for the header and the button over it, not a colour: it takes the page's, unless
 * the editor gave it one (a pale picture that needs dark words).
 */
export function inPageColour(modules: PageModule[], colour: PageColourName): PageModule[] {
  if (colour === 'light') return modules
  return modules.map((module) => ({ ...module, theme: module.type === 'heroMedia' ? (module.theme ?? colour) : null }))
}
