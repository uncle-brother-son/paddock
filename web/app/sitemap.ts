import type { MetadataRoute } from 'next'

import { readSitemap } from '@/lib/seo/sitemap'

// sitemap.xml (W111): read when it is asked for, as the pages are (lib/seo/sitemap.ts), so a page published in Sanity or
// an event put on sale is in it at once. robots.txt names it on the live domain alone.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return readSitemap()
}
