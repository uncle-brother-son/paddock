import type { Stripe, StripeCardCvcElement, StripeCardExpiryElement, StripeCardNumberElement, StripeElements, StripeElementStyle, StripeError } from '@stripe/stripe-js'
import { loadStripe } from '@stripe/stripe-js/pure'

import { CHECKOUT_ADDRESS } from '@/lib/routes/checkout'

import type {
  CardBilling,
  CardFieldName,
  CardFieldOptions,
  FieldLook,
  MountedField,
  MountedWallet,
  PaymentSeam,
  PaymentToConfirm,
  RecurringRequest,
  StripeOutcome,
  WalletOptions,
  WalletsHere,
} from './payment-seam'
import { publishableKey } from './publishable-key'

// W90b (WQ152; W89a plan L8): Stripe in the browser, the checkout's real payment seam (payment-seam.ts says what the
// page asks of it). Stripe.js is loaded from js.stripe.com only when the checkout asks for it (`@stripe/stripe-js/pure`:
// nothing loads on any other page), with the publishable key, a build variable: `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`
// (Wayne sets it: the test key until go-live). Unset, or the script blocked, the page says card payments can't be taken
// just now and places no order.
//
// The loader is pinned to Stripe.js "Dahlia" (@stripe/stripe-js 9.x), the release the Worker's own API version is
// (`2026-07-29.dahlia`, server/stripe/client.ts): the Worker makes every intent for cards only (`payment_method_types:
// ['card']`), and the wallet button's Elements must be made the same way (`paymentMethodTypes: ['card']`), which the
// next release ("Endive") no longer takes. The two move together.
//
// Cards only, everywhere: no Payment Element, no Link (the card number's Link button is off), and of the wallet
// button's payment methods only the wallet chosen.

/**
 * The build variable's value (Next writes it in at build time). Publishable: it is meant to be in the page. W90b2 (the
 * W90b review's S9): used only when it is a publishable key by its start (`pk_test_`, `pk_live_`); the build itself
 * stops on anything else (next.config.ts), so a secret key set here by mistake never reaches a page.
 */
export const STRIPE_PUBLISHABLE_KEY = publishableKey(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)

let loading: Promise<Stripe | null> | null = null

/** Stripe.js, once for the page; null with no key, or when its script can't be loaded (asked again on the next try). */
export function stripeJs(key: string = STRIPE_PUBLISHABLE_KEY): Promise<Stripe | null> {
  if (typeof window === 'undefined' || key === '') return Promise.resolve(null)
  if (loading) return loading
  const asked = loadStripe(key)
    .catch(() => null)
    .then((stripe) => {
      if (!stripe && loading === asked) loading = null
      return stripe
    })
  loading = asked
  return asked
}

/**
 * What Stripe.js answered, for the page: only a card's own words are kept (a decline, a wrong security code, a card
 * number it can't read), which Stripe says can be shown as they are. Anything else (3D Secure failed or given up, a
 * fault) has no words here: the Worker's settle says how the payment ended.
 */
export function outcomeOf(error: Pick<StripeError, 'type' | 'message'> | undefined): StripeOutcome {
  const cards = error !== undefined && (error.type === 'card_error' || error.type === 'validation_error')
  return { cardWords: cards && error.message ? error.message : null }
}

/** The fields' style from the page's tokens. A wrong entry keeps its colour: the box and the words beneath say so. */
export function styleOf(look: FieldLook): StripeElementStyle {
  const words = { color: look.color, fontFamily: look.fontFamily, fontSize: look.fontSize, fontWeight: look.fontWeight }
  return {
    base: { ...words, fontSmoothing: 'antialiased', '::placeholder': { color: look.placeholderColor }, ':-webkit-autofill': { color: look.color } },
    invalid: { color: look.color },
  }
}

/** Apple Pay's recurring request as Stripe takes it (W89d): a merchant token where Apple and the bank give one. */
export function applePayOf(recurring: RecurringRequest) {
  return {
    recurringPaymentRequest: {
      paymentDescription: recurring.description,
      managementURL: recurring.manageAt,
      regularBilling: {
        label: recurring.description,
        amount: recurring.amount,
        recurringPaymentIntervalUnit: recurring.every,
        recurringPaymentIntervalCount: 1,
        // The London date at midday, so it is that day wherever in the UK's hours the device thinks it is.
        recurringPaymentStartDate: new Date(`${recurring.from}T12:00:00Z`),
      },
    },
  }
}

/** Every payment method but the wallet chosen is off: only that wallet's button is ever drawn (WQ128). */
const only = (wallet: 'apple_pay' | 'google_pay' | 'both') =>
  ({
    applePay: wallet === 'google_pay' ? 'never' : 'auto',
    googlePay: wallet === 'apple_pay' ? 'never' : 'auto',
    link: 'never',
    paypal: 'never',
    amazonPay: 'never',
    klarna: 'never',
  }) as const

const NO_WALLETS: WalletsHere = { applePay: false, googlePay: false }

/** How long the page waits to hear which wallets the device has before it takes it there are none. */
const WALLETS_WAIT_MS = 15_000

/** A figure for the unseen button that only asks which wallets the device has (it is never pressed): £1, in pence. */
const ASKING_AMOUNT = 100

/**
 * Takes one of Stripe's elements away. Stripe throws when asked to destroy one it has already destroyed itself (one
 * that failed to load): it is gone either way.
 */
export function takeAway(element: { destroy: () => void } | null | undefined): void {
  try {
    element?.destroy()
  } catch {
    // Already gone.
  }
}

type CardElement = StripeCardNumberElement | StripeCardExpiryElement | StripeCardCvcElement

/** The three card fields share one Elements group: Stripe confirms the number with the expiry and code beside it. */
type CardGroup = { elements: StripeElements; fields: Map<CardFieldName, CardElement> }

/** The real seam. One a page (the fields of one card form, the wallets asked once). */
export function stripeSeam(load: () => Promise<Stripe | null> = stripeJs): PaymentSeam {
  let group: CardGroup | null = null
  let walletsAsked: Promise<WalletsHere> | null = null

  const mountCardField = (field: CardFieldName, container: HTMLElement, options: CardFieldOptions): MountedField => {
    let gone = false
    let element: CardElement | null = null
    void load().then((stripe) => {
      if (!stripe || gone) return
      const source = options.look.fontSource
      group ??= {
        elements: stripe.elements({ locale: 'en-GB', fonts: source ? [{ family: source.family, src: `url(${source.src})`, weight: source.weight }] : [] }),
        fields: new Map(),
      }
      const mine = group
      // The box was drawn again (another screen size): the field it had goes, and a new one takes its place.
      takeAway(mine.fields.get(field))
      const shared = { style: styleOf(options.look), placeholder: options.placeholder }
      const made: CardElement =
        field === 'cardNumber'
          ? mine.elements.create('cardNumber', { ...shared, showIcon: false, disableLink: true })
          : field === 'cardExpiry'
            ? mine.elements.create('cardExpiry', shared)
            : mine.elements.create('cardCvc', shared)
      // Each kind of field has its own `on`; the three events used are the same on all of them.
      const listen = made as StripeCardNumberElement
      listen.on('ready', () => options.onReady())
      listen.on('change', (event) => options.onChange({ empty: event.empty, complete: event.complete, error: event.error?.message ?? null }))
      listen.on('focus', () => options.onFocus(true))
      listen.on('blur', () => options.onFocus(false))
      made.mount(container)
      mine.fields.set(field, made)
      element = made
    })
    return {
      focus: () => element?.focus(),
      unmount: () => {
        gone = true
        if (!element || !group) return
        if (group.fields.get(field) === element) group.fields.delete(field)
        takeAway(element)
        element = null
        // The last field gone: the next card form starts with a group of its own.
        if (group.fields.size === 0) group = null
      },
    }
  }

  const confirmCard = async (payment: PaymentToConfirm, billing: CardBilling): Promise<StripeOutcome> => {
    try {
      const stripe = await load()
      const number = group?.fields.get('cardNumber') as StripeCardNumberElement | undefined
      if (!stripe || !number) return { cardWords: null }
      const data = { payment_method: { card: number, billing_details: { name: billing.name, address: { postal_code: billing.postcode, country: 'GB' } } } }
      const result = payment.kind === 'payment' ? await stripe.confirmCardPayment(payment.clientSecret, data) : await stripe.confirmCardSetup(payment.clientSecret, data)
      return outcomeOf(result.error)
    } catch {
      return { cardWords: null }
    }
  }

  const confirmSavedCard = async (payment: PaymentToConfirm): Promise<StripeOutcome> => {
    try {
      const stripe = await load()
      if (!stripe) return { cardWords: null }
      // The Worker put the customer's saved card on it: confirmed as it is, with no card of the page's own.
      const result = payment.kind === 'payment' ? await stripe.confirmCardPayment(payment.clientSecret) : await stripe.confirmCardSetup(payment.clientSecret)
      return outcomeOf(result.error)
    } catch {
      return { cardWords: null }
    }
  }

  const wallets = (): Promise<WalletsHere> => {
    walletsAsked ??= load().then(
      (stripe) =>
        new Promise<WalletsHere>((resolve) => {
          if (!stripe) return resolve(NO_WALLETS)
          // An unseen wallet button, only to hear which wallets Stripe would draw on this device; then it is gone.
          const holder = document.createElement('div')
          holder.setAttribute('aria-hidden', 'true')
          holder.inert = true
          Object.assign(holder.style, { position: 'fixed', left: '-9999px', top: '0', width: '320px', height: '1px', overflow: 'hidden', opacity: '0', pointerEvents: 'none' })
          document.body.appendChild(holder)
          const element = stripe.elements({ mode: 'payment', amount: ASKING_AMOUNT, currency: 'gbp', paymentMethodTypes: ['card'] }).create('expressCheckout', { paymentMethods: only('both') })
          let heard = false
          const end = (here: WalletsHere) => {
            if (heard) return
            heard = true
            window.clearTimeout(timer)
            resolve(here)
            // Taken away a moment later, never from inside its own event: Stripe is still using it while it tells us.
            window.setTimeout(() => {
              takeAway(element)
              holder.remove()
            }, 0)
          }
          const timer = window.setTimeout(() => end(NO_WALLETS), WALLETS_WAIT_MS)
          element.on('ready', (event) => end({ applePay: event.availablePaymentMethods?.applePay === true, googlePay: event.availablePaymentMethods?.googlePay === true }))
          element.on('loaderror', () => end(NO_WALLETS))
          element.mount(holder)
        }),
    )
    return walletsAsked
  }

  const mountWallet = (container: HTMLElement, options: WalletOptions): MountedWallet => {
    let gone = false
    let elements: StripeElements | null = null
    // The sheet's figure: the quote's as it stands when Stripe has loaded, and each one after.
    let amount = options.amount
    let unmount = () => {}
    void load().then((stripe) => {
      if (gone) return
      if (!stripe) return options.onShown(false)
      // The Worker's intent is for cards only and, with a membership, keeps the card for its renewals: the same here.
      const kept = options.keepCard ? { setupFutureUsage: 'off_session' as const } : {}
      // The button's corners are Pay Now's (the Appearance API's one setting a wallet button takes).
      const appearance = { variables: { borderRadius: options.radius } }
      const group =
        options.mode === 'payment'
          ? stripe.elements({ mode: 'payment', amount, currency: 'gbp', paymentMethodTypes: ['card'], appearance, ...kept })
          : stripe.elements({ mode: 'setup', currency: 'gbp', paymentMethodTypes: ['card'], setupFutureUsage: 'off_session', appearance })
      elements = group
      const element = group.create('expressCheckout', {
        buttonHeight: options.height,
        // WQ128: the wallet's light button on the Dark checkout.
        buttonTheme: { applePay: 'white', googlePay: 'white' },
        buttonType: { applePay: 'plain', googlePay: 'plain' },
        paymentMethods: only(options.wallet),
        layout: { maxColumns: 1, maxRows: 1, overflow: 'never' },
        // The wallet is only a way to pay: the page has asked for everything else itself.
        emailRequired: false,
        phoneNumberRequired: false,
        shippingAddressRequired: false,
        billingAddressRequired: true,
      })
      element.on('ready', (event) => {
        const here = event.availablePaymentMethods
        options.onShown(options.wallet === 'apple_pay' ? here?.applePay === true : here?.googlePay === true)
      })
      element.on('loaderror', () => options.onShown(false))
      element.on('click', (event) => {
        if (!options.onPress()) return event.reject()
        const recurring = options.recurring()
        event.resolve(recurring ? { applePay: applePayOf(recurring) } : undefined)
      })
      element.on('cancel', () => options.onCancel())
      element.on('confirm', (event) => {
        // A redirect never happens for a card; were one ever asked for, the checkout settles its own attempt on arrival.
        const confirmParams = { return_url: `${window.location.origin}${CHECKOUT_ADDRESS}` }
        options.onConfirm({
          submit: async () => {
            try {
              const { error } = await group.submit()
              return error ? { ok: false, message: outcomeOf(error).cardWords } : { ok: true }
            } catch {
              return { ok: false, message: null }
            }
          },
          confirm: async (payment) => {
            try {
              const result =
                payment.kind === 'payment'
                  ? await stripe.confirmPayment({ elements: group, clientSecret: payment.clientSecret, confirmParams, redirect: 'if_required' })
                  : await stripe.confirmSetup({ elements: group, clientSecret: payment.clientSecret, confirmParams, redirect: 'if_required' })
              return outcomeOf(result.error)
            } catch {
              return { cardWords: null }
            }
          },
          failed: () => event.paymentFailed({ reason: 'fail' }),
        })
      })
      element.mount(container)
      unmount = () => takeAway(element)
    })
    return {
      setAmount: (next) => {
        amount = next
        if (options.mode === 'payment') void elements?.update({ amount: next })
      },
      unmount: () => {
        gone = true
        unmount()
      },
    }
  }

  return { ready: async () => (await load()) !== null, mountCardField, confirmCard, confirmSavedCard, wallets, mountWallet }
}

/** The page's one seam (a story gives its own). */
export const STRIPE_SEAM: PaymentSeam = stripeSeam()
