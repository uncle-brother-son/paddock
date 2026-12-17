import { type NextRequest } from 'next/server'
import { contentSecurityPolicy, CSP_HEADER, newNonce } from '@/lib/security/headers'
import { updateSession } from '@/lib/supabase/middleware'

export async function middleware(request: NextRequest) {
  // An API route's answer is no page: it loads nothing.
  if (request.nextUrl.pathname.startsWith('/api/')) return await updateSession(request)

  // W111: what the page may load. It goes to the page too, which is where Next reads the nonce for its own scripts; set
  // before the session is read, as that passes the request's headers on, and over anything a visitor sent by that name.
  const policy = contentSecurityPolicy({
    nonce: newNonce(),
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    development: process.env.NODE_ENV === 'development',
  })
  request.headers.set(CSP_HEADER, policy)
  const response = await updateSession(request)
  response.headers.set(CSP_HEADER, policy)
  return response
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * and except robots.txt and sitemap.xml, which no one signs in to read (W72)
     * Feel free to modify this pattern to include more paths.
     */
    '/((?!_next/static|_next/image|favicon.ico|robots\\.txt$|sitemap\\.xml$|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
