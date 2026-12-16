import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

import { choiceCookie, COOKIE_CHOICE, standingChoice } from '@/lib/consent/choice'

import { forThisDevice, keepsSignedIn } from './keep-signed-in'

/**
 * W106: the visitor's cookie choice, sent back as it is with what is left of its 12 months, as a page is loaded. Safari
 * keeps a cookie a page's script wrote for 7 days at most, so without this its visitors would be asked again every week.
 * Only a page load (`Sec-Fetch-Dest: document`), never an API route's answer.
 */
function keepCookieChoice(request: NextRequest, response: NextResponse): void {
  if (request.headers.get('sec-fetch-dest') !== 'document' || request.nextUrl.pathname.startsWith('/api/')) return
  const now = Date.now()
  const choice = standingChoice(request.cookies.get(COOKIE_CHOICE)?.value, now)
  // Written whole, not through `cookies.set`, which would escape the value's signs: the page reads it as it wrote it.
  if (choice) response.headers.append('Set-Cookie', choiceCookie(choice, now, request.nextUrl.protocol === 'https:'))
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) =>
            request.cookies.set(name, value)
          )
          supabaseResponse = NextResponse.next({
            request,
          })
          // W85: a sign-in for this visit only ("Keep me signed in" unticked) stays one when it is refreshed.
          const keep = keepsSignedIn(request.cookies.getAll())
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, forThisDevice(options, keep))
          )
        },
      },
    }
  )

  // IMPORTANT: Avoid writing any logic between createServerClient and
  // supabase.auth.getUser(). A simple mistake could make it very hard to debug
  // issues with users being randomly logged out.

  const {
    data: { user },
  } = await supabase.auth.getUser()

  // Optionally: Add protected route logic here
  // if (!user && request.nextUrl.pathname.startsWith('/account')) {
  //   const url = request.nextUrl.clone()
  //   url.pathname = '/login'
  //   return NextResponse.redirect(url)
  // }

  keepCookieChoice(request, supabaseResponse)
  return supabaseResponse
}
