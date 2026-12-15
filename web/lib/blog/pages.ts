import { connection } from 'next/server'
import { cache } from 'react'

import type { Found } from '@/lib/pages/read'
import { readSanity } from '@/lib/sanity/read'
import { movedAddress } from '@/lib/sanity/redirects'
import type { BlogPost, BlogPostCard, BlogSettings } from '@/lib/sanity/schemas'

import { blogCategories, type BlogCategoryOption } from './listing'

// W95: what the blog at /blog and a post at /blog/[slug] are made of: Sanity's published documents only. Each is read
// once for a request, though a route asks twice: for its title and for the page itself. A read that fails throws: a
// page that could not be read is an error, never a "not found" or an empty blog.

/** Blog settings (its title, intro and SEO), or null when it isn't published. */
export const readBlogSettings = cache(async (): Promise<BlogSettings | null> => {
  await connection()
  return readSanity('blogSettings')
})

/** Every published post as its card needs it: the blog's list, and what a post's previous and next are found in (W97). */
export const readBlogPosts = cache(async (): Promise<BlogPostCard[]> => {
  await connection()
  return readSanity('blogPosts')
})

export type Blog = { settings: BlogSettings | null; posts: BlogPostCard[]; categories: BlogCategoryOption[] }

/** The whole blog: its settings, every post as its card needs it, and the categories that hold one. */
export const readBlog = cache(async (): Promise<Blog> => {
  const [posts, settings] = await Promise.all([readBlogPosts(), readBlogSettings()])
  return { settings, posts, categories: blogCategories(posts) }
})

/** The post at /blog/[slug]: the post, the address it moved to (an old slug: W72a), or nothing (a 404). */
export const findBlogPost = cache(async (slug: string): Promise<Found<BlogPost>> => {
  await connection()
  const page = await readSanity('blogPost', slug)
  if (page) return { page, movedTo: null }
  const movedTo = await movedAddress('post', slug)
  return movedTo ? { page: null, movedTo } : { page: null, movedTo: null }
})
