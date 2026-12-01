import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'

import { InfoPageView } from '@/components/info/InfoPageView'
import { readSiteSettings } from '@/lib/frame/read'
import { infoMenuEntries } from '@/lib/info/view'
import { findInfoPage, readInfoMenu } from '@/lib/pages/read'
import { pageMetadata } from '@/lib/seo/metadata'

// An info page at /info/[slug] (W73b; WQ26): Terms, Privacy, Health & Safety and the like. W90c2 (WQ157, WQ158): in
// Figma's layout (components/info/InfoPageView.tsx): the title, the side menu of every info page, and the parts Sanity
// holds for the page. An unknown slug is a 404, an old one a permanent redirect (308) to the page's address now (W72a).

type Props = { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params
  const [{ page }, settings] = await Promise.all([findInfoPage(slug), readSiteSettings()])
  return page ? pageMetadata({ path: `/info/${page.slug}`, title: page.title, seo: page.seo, settings }) : {}
}

export default async function InfoPage({ params }: Props) {
  const { slug } = await params
  const [{ page, movedTo }, menu] = await Promise.all([findInfoPage(slug), readInfoMenu()])
  if (movedTo) permanentRedirect(movedTo)
  if (!page) notFound()
  return <InfoPageView page={page} menu={infoMenuEntries(menu, page.slug)} />
}
