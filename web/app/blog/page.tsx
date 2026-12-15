import type { Metadata } from 'next'

import { BlogListing } from '@/components/blog/BlogListing'
import { BLOG_ADDRESS, blogListing, blogQuery } from '@/lib/blog/listing'
import { readBlog, readBlogSettings } from '@/lib/blog/pages'
import { readSiteSettings } from '@/lib/frame/read'
import { pageMetadata } from '@/lib/seo/metadata'

// The blog at /blog (W95; WQ272): every published post, newest first, twelve to a page. The category, the sort and the
// page are in the address (?category=&sort=&page=); a value it doesn't know is the default, never an error. Its title,
// description and link preview are Blog settings', then Site settings'; its canonical address is /blog whatever the
// query (docs/build-standards.md, section 2).

/** Blog settings' title, until an editor has published one. */
const BLOG_TITLE = 'Blog'

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }

export async function generateMetadata(): Promise<Metadata> {
  const [blog, settings] = await Promise.all([readBlogSettings(), readSiteSettings()])
  return pageMetadata({ path: BLOG_ADDRESS, title: blog?.title ?? BLOG_TITLE, seo: blog?.seo ?? null, settings, description: blog?.intro ?? null })
}

export default async function BlogPage({ searchParams }: Props) {
  const [params, { settings, posts, categories }] = await Promise.all([searchParams, readBlog()])
  const listing = blogListing({ posts, categories, query: blogQuery(params, categories) })
  return <BlogListing title={settings?.title ?? BLOG_TITLE} listing={listing} categories={categories} />
}
