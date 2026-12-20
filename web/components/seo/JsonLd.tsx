import { readSiteSettings } from '@/lib/frame/read'
import { healthClub, jsonLd, type JsonLdObject } from '@/lib/seo/structured-data'

/**
 * A page's data for search engines (W132; lib/seo/structured-data.ts). Nothing of it is seen, and no browser runs it: its
 * type is data, so the Content Security Policy (lib/security/headers.ts) has nothing to allow and it needs no nonce. A
 * page puts it after what it draws: the header takes its colours from main's first child (app/globals.css).
 */
export function JsonLd({ data }: { data: JsonLdObject | null }) {
  if (!data) return null
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(data) }} />
}

/** The club, on every page (the root layout draws it), from the Site settings the frame reads for the same request. */
export async function ClubJsonLd() {
  return <JsonLd data={healthClub(await readSiteSettings())} />
}
