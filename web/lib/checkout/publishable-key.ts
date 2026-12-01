// W90b2 (the W90b review's S9): Stripe's publishable key reaches the page as a build variable
// (`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`), and Next writes a `NEXT_PUBLIC_…` value into the page's script, where anyone
// can read it. So the only thing ever set there must be the publishable key: a secret key pasted in by mistake would
// be public from that build on (Stripe.js refuses to run with it, but by then it is in the file). Two holds:
//  - the build stops (next.config.ts) when the variable is set to anything that isn't a publishable key;
//  - the page uses the value only when it is one (lib/checkout/stripe.ts).
// Plain, with no imports: next.config.ts reads this before the site's own paths are set up.

/** How a publishable key starts, in Stripe's test mode and its live mode. */
const PUBLISHABLE = /^pk_(test|live)_/

/** Whether a value is a Stripe publishable key, by how it starts. */
export const isPublishableKey = (value: string): boolean => PUBLISHABLE.test(value)

/** The key the page uses: the value when it is a publishable key, else none (no card is asked for, and no order placed). */
export const publishableKey = (value: string | undefined): string => (value !== undefined && isPublishableKey(value) ? value : '')

/**
 * What is wrong with the build variable, or null. Unset (or empty) is fine: the page then says card payments aren't
 * available. Set, it must start `pk_test_` or `pk_live_`. The words never hold the value itself.
 */
export function publishableKeyProblem(value: string | undefined): string | null {
  if (value === undefined || value === '' || isPublishableKey(value)) return null
  const secret = /^(sk|rk)_/.test(value)
  return [
    "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY must be Stripe's publishable key (it starts pk_test_ or pk_live_).",
    secret ? 'What is set looks like a secret key.' : 'What is set is not one.',
    'A NEXT_PUBLIC value is written into the page for anyone to read, so the build has stopped: set the publishable key and build again.',
    ...(secret ? ['If this value has been built or pushed anywhere, roll that key in Stripe.'] : []),
  ].join(' ')
}
