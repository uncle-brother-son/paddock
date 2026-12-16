import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Brief W70a (the W70 audit's L4): what the Worker answers over HTTP is `app/api/v1/` (the staff, customer and public
// routes, each through defineRoute's sign-in check) and the two webhooks, each with its own signature check. The legacy
// routes outside `v1/` are all gone (the last at W61 and W68a); this holds that none comes back, under `app/api/` or as
// a route file anywhere else in `app/`, and that the old `pages/` router isn't used to add one.

const WEB = path.resolve(__dirname, '..')
const APP = path.join(WEB, 'app')

/** The only route files outside `app/api/v1/`, relative to web/. */
const WEBHOOKS: readonly string[] = ['app/api/sanity/webhook/route.ts', 'app/api/stripe/webhook/route.ts']
/**
 * W74a, W75a, W77a: the only `app/api/v1/` routes that ask for no sign-in (`auth: 'public'`), each a read of what the
 * site shows anyone, but W89c's guest order and its settle (PUBLIC_WRITES).
 */
const PUBLIC_ROUTES: readonly string[] = [
  'app/api/v1/shop/availability/route.ts',
  'app/api/v1/shop/bag-quote/route.ts',
  'app/api/v1/shop/booking-days/route.ts',
  'app/api/v1/shop/booking-quote/route.ts',
  'app/api/v1/shop/checkout/email/route.ts',
  'app/api/v1/shop/contact/route.ts',
  'app/api/v1/shop/event-availability/route.ts',
  'app/api/v1/shop/newsletter/route.ts',
  'app/api/v1/shop/orders/[orderId]/settle/route.ts',
  'app/api/v1/shop/orders/[orderId]/view/route.ts',
  'app/api/v1/shop/orders/route.ts',
  'app/api/v1/shop/reminders/stop/route.ts',
  'app/api/v1/shop/sessions/route.ts',
  'app/api/v1/shop/waivers/sign/route.ts',
  'app/api/v1/shop/waivers/view/route.ts',
]
/**
 * W86e: the public routes that are POSTs, each a read (the bag quote: the bag is a body; W89c: the checkout's email
 * check; W89e: a guest's order and waiver page, whose link is a body, never an address).
 */
const PUBLIC_POST_READS: readonly string[] = [
  'app/api/v1/shop/bag-quote/route.ts',
  'app/api/v1/shop/checkout/email/route.ts',
  'app/api/v1/shop/orders/[orderId]/view/route.ts',
  'app/api/v1/shop/waivers/view/route.ts',
]
/** W89e (W89a plan L11): the public reads a link opens, each checking its link before anything is read. */
const PUBLIC_LINK_READS: Readonly<Record<string, RegExp>> = {
  'app/api/v1/shop/orders/[orderId]/view/route.ts': /if \(!\(await orderTokenFits\(input\.orderId, input\.token\)\)\) throw new ApiError\('NOT_FOUND'/,
  'app/api/v1/shop/waivers/view/route.ts': /const row = await waiverLinkFits\(input\.link\)\n {2}return row \? readWaiverView\(db, row\) : NO_LONGER_VALID/,
}
/**
 * W89c (W89a plan L4, L11): the only public routes that write, each guarded by what it names here: a guest's order
 * (WQ140: always a new email), behind Turnstile, with a press key; and its settle, which only ever finishes or undoes
 * the one order its link token opens. W89e: a guest's waiver Sign, only the row its link opens. W102: the Contact page's
 * form, behind Turnstile, the other with a press key. W106: the footer's newsletter sign-up, guarded as that form is.
 */
const PUBLIC_WRITES: Readonly<Record<string, { guard: RegExp; idempotent: boolean }>> = {
  // W89c2 (W89c review S3, S7): Turnstile, for Pay's widget, inside the route's gate (run before its press key is claimed).
  'app/api/v1/shop/orders/route.ts': { guard: /\bgate: async \(request\) => \{(?:(?!\n {4}\},)[\s\S])*turnstilePasses\(request, 'pay'\)/, idempotent: true },
  'app/api/v1/shop/orders/[orderId]/settle/route.ts': { guard: /orderTokenFits\(input\.orderId, input\.token\)/, idempotent: false },
  // W89e (W89a plan 6.3, L11): a guest's Sign, which signs only the one row its waiver link opens, safe twice.
  'app/api/v1/shop/waivers/sign/route.ts': { guard: /const row = await waiverLinkFits\(input\.link\)\n {2}if \(!row\) return NO_LONGER_VALID/, idempotent: false },
  // W92p (WQ261): a guest's "Don't send me reminders", which adds only the address of the one place its link opens, safe twice.
  'app/api/v1/shop/contact/route.ts': { guard: /\bgate: async \(request\) => \{(?:(?!\n {4}\},)[\s\S])*checkoutAllowed\(request, 'contact'\)(?:(?!\n {4}\},)[\s\S])*turnstilePasses\(request, 'contact'\)/, idempotent: true },
  'app/api/v1/shop/newsletter/route.ts': { guard: /\bgate: async \(request\) => \{(?:(?!\n {4}\},)[\s\S])*checkoutAllowed\(request, 'newsletter'\)(?:(?!\n {4}\},)[\s\S])*turnstilePasses\(request, 'newsletter'\)/, idempotent: true },
  'app/api/v1/shop/reminders/stop/route.ts': { guard: /const place = await remindersLinkFits\(input\.link\)\n {2}if \(!place\) return \{ state: 'no_longer_valid' as const \}/, idempotent: false },
}
/** A file Next answers requests with, whatever its extension. */
const ROUTE_FILE = /^route\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    return statSync(full).isDirectory() ? filesUnder(full) : [path.relative(WEB, full).split(path.sep).join('/')]
  })
}

/** Every route file that is neither under `app/api/v1/` nor one of the two webhooks. */
const notAllowed = (files: readonly string[]): string[] =>
  files.filter((file) => ROUTE_FILE.test(path.posix.basename(file)) && !file.startsWith('app/api/v1/') && !WEBHOOKS.includes(file))

/** Whether a route file's text asks for no sign-in. */
const asksNoSignIn = (source: string): boolean => /\bauth\s*:\s*(?:'public'|"public"|`public`)/.test(source)

describe('the only routes are app/api/v1 and the two webhooks (W70a, L4)', () => {
  const files = filesUnder(APP)

  it('W74a: every v1 route is staff or customer, but the public ones listed here, which only read', () => {
    const routes = files.filter((file) => file.startsWith('app/api/v1/') && ROUTE_FILE.test(path.posix.basename(file)))
    const sourceOf = (file: string) => readFileSync(path.join(WEB, file), 'utf8')
    expect(routes.filter((file) => !/^app\/api\/v1\/(staff|customer)\//.test(file))).toEqual(PUBLIC_ROUTES)
    expect(routes.filter((file) => asksNoSignIn(sourceOf(file)))).toEqual(PUBLIC_ROUTES)
    // W86e: the bag quote is a POST (a bag is a body), and still only a read: never idempotent, so it can't be a write.
    // W89c (L4): the public writes are named, each with its guard; only the guest's order, (W102) the contact form's
    // message and (W106) the newsletter's sign-up take a press key.
    for (const file of PUBLIC_ROUTES) {
      const write = PUBLIC_WRITES[file]
      const post = PUBLIC_POST_READS.includes(file) || write !== undefined
      expect(sourceOf(file).match(/export const [A-Z]+/g), file).toEqual([post ? 'export const POST' : 'export const GET'])
      if (write?.idempotent) expect(sourceOf(file), file).toMatch(/\bidempotent: true\b/)
      else expect(sourceOf(file), file).not.toMatch(/idempotent/)
      if (write) expect(sourceOf(file), file).toMatch(write.guard)
      const linkRead = PUBLIC_LINK_READS[file]
      if (linkRead) expect(sourceOf(file), file).toMatch(linkRead)
    }
    expect(Object.keys(PUBLIC_WRITES).filter((file) => !PUBLIC_ROUTES.includes(file))).toEqual([])
    expect(Object.keys(PUBLIC_LINK_READS).filter((file) => !PUBLIC_POST_READS.includes(file))).toEqual([])
    expect(Object.entries(PUBLIC_WRITES).filter(([, write]) => write.idempotent).map(([file]) => file)).toEqual(['app/api/v1/shop/orders/route.ts', 'app/api/v1/shop/contact/route.ts', 'app/api/v1/shop/newsletter/route.ts'])
    // Every route says who it answers as a literal in its own file, so the check above can't be stepped round.
    expect(routes.filter((file) => !/\bauth\s*:\s*'(staff|staff_sign_in|customer|customer_sign_in|public)'/.test(sourceOf(file)))).toEqual([])
    // W85a: a login with no customer yet is answered only by the two sign-in routes, both under customer/.
    expect(routes.filter((file) => /\bauth\s*:\s*'customer_sign_in'/.test(sourceOf(file)))).toEqual(['app/api/v1/customer/sign-in/create/route.ts', 'app/api/v1/customer/sign-in/link/route.ts'])
    expect(['{ auth: "public" }', "{ auth : 'public', input }", "{ auth: 'staff' }"].map(asksNoSignIn)).toEqual([true, true, false])
  })

  it('no other route file, anywhere in app/; both webhooks and the v1 routes are there', () => {
    expect(notAllowed(files)).toEqual([])
    for (const webhook of WEBHOOKS) expect(files).toContain(webhook)
    expect(files.filter((file) => file.startsWith('app/api/v1/') && ROUTE_FILE.test(path.posix.basename(file))).length).toBeGreaterThan(100)
  })

  it('app/api holds v1, stripe/webhook and sanity/webhook, and nothing else but notes', () => {
    const outsideV1 = files.filter((file) => file.startsWith('app/api/') && !file.startsWith('app/api/v1/'))
    expect(outsideV1.filter((file) => !/^app\/api\/(stripe|sanity)\/webhook\//.test(file) && !/(^|\/)README\.md$/.test(file))).toEqual([])
  })

  it('no pages/ router', () => {
    for (const dir of ['pages', 'src/pages', 'src/app']) expect(existsSync(path.join(WEB, dir)), dir).toBe(false)
  })

  it('the check sees one put back, whatever it is called', () => {
    const back = ['app/api/catalog/update-tier-price/route.ts', 'app/api/test/route.js', 'app/api/stripe/webhook/replay/route.ts', 'app/api/sanity/route.tsx', 'app/shop/route.ts', 'app/api/v1x/route.ts', 'app/route.mjs']
    expect(notAllowed(['app/api/v1/staff/orders/route.ts', ...WEBHOOKS, 'app/api/stripe/webhook/dispatch.ts', 'app/page.tsx', ...back])).toEqual(back)
  })
})
