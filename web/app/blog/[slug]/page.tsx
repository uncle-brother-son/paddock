import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'

import { PageModules } from '@/components/modules/PageModules'
import { JsonLd } from '@/components/seo/JsonLd'
import { BLOG_ADDRESS, postArticle } from '@/lib/blog/listing'
import { postNeighbours } from '@/lib/blog/neighbours'
import { findBlogPost, readBlogPosts } from '@/lib/blog/pages'
import { readSiteSettings } from '@/lib/frame/read'
import { stillOf } from '@/lib/sanity/media'
import { pageMetadata } from '@/lib/seo/metadata'
import { blogPostingData } from '@/lib/seo/structured-data'

// A blog post at /blog/[slug] (W95; WQ272): its modules, as a content page's, with its own title, category and date in
// its Article Header. A slug no published post has is a 404; one a post had before answers with a permanent redirect
// (308) to where it is now (W72a). Its title is "{Title} | The Paddock", its description its excerpt and its link
// preview its featured picture (a video's poster), each unless its SEO section says otherwise. It ends with the previous
// and next posts (W97; WQ288), which the site draws: no editor adds them. W132: and its facts for search engines. Never
// `dynamicParams = false` here (docs/build-standards.md, section 6).

type Props = { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params
  const [{ page }, settings] = await Promise.all([findBlogPost(slug), readSiteSettings()])
  // Nothing here: the page below answers with the redirect or the 404.
  if (!page) return {}
  const still = page.media ? stillOf(page.media) : null
  return pageMetadata({
    path: `${BLOG_ADDRESS}/${page.slug}`,
    title: page.title,
    seo: page.seo,
    settings,
    description: page.excerpt,
    picture: still ? { ...still.wide, alt: still.alt } : null,
  })
}

export default async function BlogPostPage({ params }: Props) {
  const { slug } = await params
  const [{ page, movedTo }, posts, settings] = await Promise.all([findBlogPost(slug), readBlogPosts(), readSiteSettings()])
  if (movedTo) permanentRedirect(movedTo)
  if (!page) notFound()
  return (
    <>
      <PageModules modules={page.modules} heading={page.title} post={postArticle(page)} foot={postNeighbours(posts, page.id)} />
      <JsonLd data={blogPostingData({ post: page, settings })} />
    </>
  )
}
