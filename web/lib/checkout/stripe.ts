import type {
  Stripe,
  StripeCardCvcElement,
  StripeCardExpiryElement,
  StripeCardNumberElement,
  StripeElements,
  StripeElementStyle,
  StripeError,
  StripeExpressCheckoutElementOptions,
} from '@stripe/stripe-js'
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
  WalletKind,
  WalletOptions,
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
// Cards only, everywhere: no Payment Element, no Link (the card number's Link button is off), and each wallet's
// button draws its own wallet alone.
//
// W90d3: there is no longer a separate, unseen element that only asks which wallets the device has. It was made with
// other options than the button, so it answered "Apple Pay is here" on Wayne's iPhone while the button itself, asked
// for a layout Stripe.js refuses, drew nothing and said nothing. Each wallet's own button now answers for itself.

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

/**
 * W92h: a card-save's id ("seti_..."), for the page to give the Worker (the account's Update card and Add card). The id
 * in Stripe's answer when it names one (its SetupIntent, or the one on its error); else the id the client secret starts
 * with ("seti_..._secret_..."), so the Worker can still be asked how the card-save ended when Stripe.js gave no answer
 * that names it (a dropped connection). The Worker takes none of it on trust: it reads the card-save from Stripe by
 * this id, and refuses one that isn't the customer's.
 */
export function setupIntentIdOf(clientSecret: string, answered?: { id?: string } | null): string | undefined {
  if (answered?.id) return answered.id
  return /^(seti_[A-Za-z0-9_]+?)_secret_/.exec(clientSecret)?.[1]
}

/** W92h: a card-save's outcome with its id (`setupIntentIdOf`); a payment's as it is. */
function withSetupId(payment: PaymentToConfirm, outcome: StripeOutcome, answered?: { id?: string } | null): StripeOutcome {
  const id = payment.kind === 'setup' ? setupIntentIdOf(payment.clientSecret, answered) : undefined
  return id ? { ...outcome, setupIntentId: id } : outcome
}

/**
 * The fields' style from the page's tokens. A wrong entry keeps its colour: the box and the words beneath say so.
 * W92x (WQ217): the numbers' setting goes as `fontVariant`, the only one of Stripe's style keys that carries it (there is
 * no `fontVariantNumeric` or `fontFeatureSettings`). Real Stripe.js took `lining-nums proportional-nums` there and its
 * card number input computed exactly that, with nothing said in the console (a probe page, W92x).
 */
export function styleOf(look: FieldLook): StripeElementStyle {
  const words = { color: look.color, fontFamily: look.fontFamily, fontSize: look.fontSize, fontWeight: look.fontWeight, fontVariant: look.fontVariantNumeric }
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

/** Every payment method but this wallet is off: only its button is ever drawn in its element (WQ128). */
const only = (wallet: WalletKind) =>
  ({
    applePay: wallet === 'apple_pay' ? 'auto' : 'never',
    googlePay: wallet === 'google_pay' ? 'auto' : 'never',
    link: 'never',
    paypal: 'never',
    amazonPay: 'never',
    klarna: 'never',
  }) as const

/**
 * What Stripe.js is asked for a wallet's button (W90b; W90d3): one button, Pay Now's height, in the wallet's light
 * style, with every other payment method off.
 *
 * `layout` (W90d3, the fault found on Wayne's iPhone): Stripe.js takes `overflow: 'never'` (never its "show more"
 * menu) only with `maxRows: 0` (as many rows as there are buttons, and there is one). W90b asked for `maxRows: 1`
 * with it. Stripe.js checks that only once the element is in the page, and then throws inside itself ("options.layout.
 * overflow: 'never' is only supported when options.layout.maxRows is 0"), where nothing here can catch it: the element
 * draws nothing and sends no event at all, so the wallet stayed chosen with no button and no Pay Now.
 * lib/checkout/payment.test.ts holds the rule to what is asked here.
 */
export function walletButtonOptions(options: Pick<WalletOptions, 'wallet' | 'height'>): StripeExpressCheckoutElementOptions {
  return {
    buttonHeight: options.height,
    // WQ128: the wallet's light button on the Dark checkout.
    buttonTheme: { applePay: 'white', googlePay: 'white' },
    buttonType: { applePay: 'plain', googlePay: 'plain' },
    paymentMethods: only(options.wallet),
    layout: { maxColumns: 1, maxRows: 0, overflow: 'never' },
    // The wallet is only a way to pay: the page has asked for everything else itself.
    emailRequired: false,
    phoneNumberRequired: false,
    shippingAddressRequired: false,
    billingAddressRequired: true,
  }
}

/**
 * W90d3: how long a wallet's button is given to say anything at all. An option Stripe.js won't take is thrown inside
 * Stripe.js once the element is in the page (above), and the element then never answers: silence this long is "this
 * wallet's button isn't here", so nothing waits on it for ever.
 */
export const WALLET_WAIT_MS = 15_000

/**
 * W90d3: once Stripe says the wallet can be used here, how long the button on show is given for its frame to take a
 * button's size, and how often it is looked at. Only time spent on show and on screen counts (`chosen`, `onScreen`):
 * a browser doesn't draw a frame from another site while it is out of the window, or the page isn't being shown, and
 * Stripe's frame has no size until it is drawn (measured: 8px high for as long as it was below the fold, 48px within
 * a second of being scrolled to). So this is never a clock running against a button nobody could have seen yet, and
 * never against an unseen one: whether a browser sizes a frame it is hardly showing is the browser's own business.
 */
export const WALLET_DRAW_MS = 6_000
export const WALLET_LOOK_EVERY_MS = 250

/**
 * W90d3: whether Stripe's frame in the container has a button's size. Stripe draws its button in a frame of its own
 * and sizes that frame itself: with a button it is the button's height and a little more; with none it is a pixel or
 * two (2px, measured on the deployed page with the fault above). Half Pay Now's height tells the two apart. It is
 * the frame's own size, so a container that is unseen (clipped to a pixel, as the page keeps a wallet's button until
 * its wallet is chosen) measures the same.
 */
export function drawnIn(container: Pick<HTMLElement, 'querySelector'>, height: number): boolean {
  const frame = container.querySelector('iframe')?.getBoundingClientRect()
  return frame !== undefined && frame.width > 0 && frame.height >= height / 2
}

/** Where the page is looked at from: whether it is being shown at all (not a tab in the background), and the window's size. */
export type View = { visible: boolean; width: number; height: number }

/** The window as it is now. Outside a browser there is none: taken as shown, and as large as anything. */
const viewNow = (): View =>
  typeof document === 'undefined' ? { visible: true, width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY } : { visible: document.visibilityState === 'visible', width: window.innerWidth, height: window.innerHeight }

/** W90d3: whether any of the container is in the window of a page that is being shown: only then is Stripe's frame in it drawn at all. */
export function onScreen(container: Pick<HTMLElement, 'getBoundingClientRect'>, view: View): boolean {
  const box = container.getBoundingClientRect()
  return view.visible && box.width > 0 && box.bottom > 0 && box.top < view.height && box.right > 0 && box.left < view.width
}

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

/** The real seam. One a page (the fields of one card form; each wallet's own button). `view`: the window as it is now (a test gives its own). */
export function stripeSeam(load: () => Promise<Stripe | null> = stripeJs, view: () => View = viewNow): PaymentSeam {
  let group: CardGroup | null = null

  const mountCardField = (field: CardFieldName, container: HTMLElement, options: CardFieldOptions): MountedField => {
    let gone = false
    let element: CardElement | null = null
    /** The newest look the box was read to have (WQ252: `restyle` may come before Stripe.js has loaded). */
    let look = options.look
    void load().then((stripe) => {
      if (!stripe || gone) return
      const source = look.fontSource
      group ??= {
        elements: stripe.elements({ locale: 'en-GB', fonts: source ? [{ family: source.family, src: `url(${source.src})`, weight: source.weight }] : [] }),
        fields: new Map(),
      }
      const mine = group
      // The box was drawn again (another screen size): the field it had goes, and a new one takes its place.
      takeAway(mine.fields.get(field))
      const shared = { style: styleOf(look), placeholder: options.placeholder }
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
      // Stripe.js merges what it is told into the field as it stands (its own way to follow the screen's size).
      restyle: (next) => {
        look = next
        element?.update({ style: styleOf(next) })
      },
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
    // W92h: whether Stripe was given the card to confirm (a card-save's outcome then carries its id, answered or not).
    let asked = false
    try {
      const stripe = await load()
      const number = group?.fields.get('cardNumber') as StripeCardNumberElement | undefined
      if (!stripe || !number) return { cardWords: null }
      const data = { payment_method: { card: number, billing_details: { name: billing.name, address: { postal_code: billing.postcode, country: 'GB' } } } }
      asked = true
      if (payment.kind === 'payment') return outcomeOf((await stripe.confirmCardPayment(payment.clientSecret, data)).error)
      const result = await stripe.confirmCardSetup(payment.clientSecret, data)
      return withSetupId(payment, outcomeOf(result.error), result.setupIntent ?? result.error?.setup_intent)
    } catch {
      return asked ? withSetupId(payment, { cardWords: null }) : { cardWords: null }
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

  /**
   * A wallet's own button (W90b; W90d3). The page goes by nothing but what this button says of itself (`onShown`), so
   * every way it can fail ends in "not here", never in silence:
   *  - Stripe.js says the wallet can be used here (`availablepaymentmethodschange`, the event Stripe now gives for
   *    it; the `ready` event's older `availablePaymentMethods`, which Stripe has deprecated for that event, is
   *    listened to only until the newer one has been heard): here. It is this very element's word, and enough to
   *    offer the wallet;
   *  - it says the wallet can't be, it fails to load, or Stripe.js refuses what it is asked (thrown here, or thrown
   *    inside Stripe.js so that the element never answers: `WALLET_WAIT_MS`): not here;
   *  - it says the wallet can be used and then, on show (`chosen`) and on screen for `WALLET_DRAW_MS`, has drawn
   *    nothing, or has lost what it drew (`drawnIn`): not here, so the page goes back to a card and says so. That
   *    stands (the page has told the customer the wallet isn't available) until Stripe says the wallet went and came
   *    back: its frame being drawn again where it is kept unseen brings nothing back. An unseen button is never
   *    given up on;
   *  - and it is followed for as long as it is mounted: a later answer from Stripe changes what the page is told.
   */
  const mountWallet = (container: HTMLElement, options: WalletOptions): MountedWallet => {
    let gone = false
    let elements: StripeElements | null = null
    // The sheet's figure: the quote's as it stands when Stripe has loaded, and each one after.
    let amount = options.amount
    let unmount = () => {}
    /** What the button last said of itself (null: nothing yet). The page is told only when that changes. */
    let said: boolean | null = null
    /** On show and on screen `WALLET_DRAW_MS` in all with nothing drawn. Only Stripe saying the wallet went and came back ends that. */
    let givenUp = false
    /** How long it has been on show and on screen with nothing drawn, since it was last seen drawn there (or Stripe last said the wallet came). */
    let seen = 0
    let waiting: ReturnType<typeof setTimeout> | undefined
    let looking: ReturnType<typeof setInterval> | undefined
    const say = (shown: boolean) => {
      if (gone || said === shown) return
      said = shown
      options.onShown(shown)
    }
    const stopLooking = () => {
      clearInterval(looking)
      looking = undefined
    }
    /**
     * One look at a button Stripe says can be used here, every `WALLET_LOOK_EVERY_MS` for as long as it says so. The
     * button on show, on screen `WALLET_DRAW_MS` in all since it was last seen drawn there with no frame of a button's
     * size (never drawn, or drawn and then gone), isn't here, and the looking ends. Time unseen, out of the window, or
     * in a page not being shown never counts (`chosen`, `onScreen`).
     */
    const look = () => {
      // Only the button on show has anything to tell: an unseen one is offered on its own word, drawn or not.
      if (!options.chosen()) return
      if (drawnIn(container, options.height)) {
        seen = 0
        return
      }
      if (!onScreen(container, view())) return
      seen += WALLET_LOOK_EVERY_MS
      if (seen < WALLET_DRAW_MS) return
      givenUp = true
      stopLooking()
      say(false)
    }
    /** The element's own answer about this wallet, each time it gives one. */
    const answered = (here: boolean) => {
      clearTimeout(waiting)
      if (!here) {
        // The wallet went: whatever was thought of its button is over, and one that comes back starts from nothing.
        stopLooking()
        givenUp = false
        seen = 0
        return say(false)
      }
      // Said over again of a button already given up on, it changes nothing: nothing was drawn when it was on show.
      if (givenUp) return
      // Its own word is enough to offer it; from here on it is looked at.
      say(true)
      looking ??= setInterval(look, WALLET_LOOK_EVERY_MS)
    }
    void load().then((stripe) => {
      if (gone) return
      if (!stripe) return say(false)
      // An element that never answers at all (Stripe.js threw inside itself: see `walletButtonOptions`) is not here.
      waiting = setTimeout(() => answered(false), WALLET_WAIT_MS)
      try {
        mountIn(stripe)
      } catch {
        // Stripe.js refused outright what it was asked: there is no button.
        answered(false)
      }
    })
    const mountIn = (stripe: Stripe) => {
      // The Worker's intent is for cards only and, with a membership, keeps the card for its renewals: the same here.
      const kept = options.keepCard ? { setupFutureUsage: 'off_session' as const } : {}
      // The button's corners are Pay Now's (the Appearance API's one setting a wallet button takes).
      const appearance = { variables: { borderRadius: options.radius } }
      const group =
        options.mode === 'payment'
          ? stripe.elements({ mode: 'payment', amount, currency: 'gbp', paymentMethodTypes: ['card'], appearance, ...kept })
          : stripe.elements({ mode: 'setup', currency: 'gbp', paymentMethodTypes: ['card'], setupFutureUsage: 'off_session', appearance })
      elements = group
      const element = group.create('expressCheckout', walletButtonOptions(options))
      unmount = () => takeAway(element)
      const mine = options.wallet === 'apple_pay' ? 'applePay' : 'googlePay'
      let changeHeard = false
      element.on('availablepaymentmethodschange', (event) => {
        changeHeard = true
        answered(event.paymentMethods?.[mine]?.available === true)
      })
      element.on('ready', (event) => {
        if (!changeHeard) answered(event.availablePaymentMethods?.[mine] === true)
      })
      element.on('loaderror', () => answered(false))
      element.on('click', (event) => {
        if (!options.onPress()) return event.reject()
        const recurring = options.recurring()
        event.resolve(recurring ? { applePay: applePayOf(recurring) } : undefined)
      })
      element.on('cancel', () => options.onCancel())
      element.on('confirm', (event) => {
        // A redirect never happens for a card; were one ever asked for, the checkout settles its own attempt on arrival
        // (W92h: the account's card popup gives its own page, `returnTo`).
        const confirmParams = { return_url: `${window.location.origin}${options.returnTo ?? CHECKOUT_ADDRESS}` }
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
              if (payment.kind === 'payment') return outcomeOf((await stripe.confirmPayment({ elements: group, clientSecret: payment.clientSecret, confirmParams, redirect: 'if_required' })).error)
              const result = await stripe.confirmSetup({ elements: group, clientSecret: payment.clientSecret, confirmParams, redirect: 'if_required' })
              return withSetupId(payment, outcomeOf(result.error), result.setupIntent ?? result.error?.setup_intent)
            } catch {
              // W92h: Stripe was asked: a card-save's outcome still carries its id, for the Worker to say how it ended.
              return withSetupId(payment, { cardWords: null })
            }
          },
          failed: () => event.paymentFailed({ reason: 'fail' }),
        })
      })
      element.mount(container)
    }
    return {
      setAmount: (next) => {
        amount = next
        if (options.mode === 'payment') void elements?.update({ amount: next })
      },
      unmount: () => {
        gone = true
        clearTimeout(waiting)
        stopLooking()
        unmount()
      },
    }
  }

  return { ready: async () => (await load()) !== null, mountCardField, confirmCard, confirmSavedCard, mountWallet }
}

/** The page's one seam (a story gives its own). */
export const STRIPE_SEAM: PaymentSeam = stripeSeam()
