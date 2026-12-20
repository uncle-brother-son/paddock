import 'server-only'
import Stripe from 'stripe'
import type { StripeLimits } from './limits'

/**
 * The one way rules reach Stripe. A rule takes a StripeClient as an argument, so tests pass
 * FakeStripe (fake.ts) and only the route builds the real one. It lists just the calls in use: add
 * to it, and to the fake, when a rule needs another.
 *
 * Stripe calls never go inside db.transaction. Each one that moves money carries a key from
 * stripeIdempotencyKey, built from the order's id. outcome.ts reads what comes back.
 */
export interface StripeClient {
  /**
   * W11a (review L1): the mode of the key in use, read from the key itself: true for a live key, false
   * for a test key, null when the key doesn't say. Stripe answers 404 for an object made in the other
   * mode, so a 404 is "never existed" only when this matches the mode the object was made in.
   */
  readonly keyLivemode: boolean | null
  paymentIntents: {
    create(params: Stripe.PaymentIntentCreateParams, options?: Stripe.RequestOptions): Promise<Stripe.PaymentIntent>
    retrieve(id: string, params?: Stripe.PaymentIntentRetrieveParams, options?: Stripe.RequestOptions): Promise<Stripe.PaymentIntent>
    cancel(id: string, params?: Stripe.PaymentIntentCancelParams, options?: Stripe.RequestOptions): Promise<Stripe.PaymentIntent>
    list(params: Stripe.PaymentIntentListParams, options?: Stripe.RequestOptions): Promise<Stripe.ApiList<Stripe.PaymentIntent>>
  }
  /**
   * W11: the reader's card-save with no charge (createTerminalSetupIntent), and reading it back (resolve-saved-card).
   * W89d (W89a plan L10): a website membership with nothing to pay today saves its card with one, which settle cancels
   * when the customer never confirms it (as a website PaymentIntent is: nothing is held between attempts).
   */
  setupIntents: {
    create(params: Stripe.SetupIntentCreateParams, options?: Stripe.RequestOptions): Promise<Stripe.SetupIntent>
    retrieve(id: string, params?: Stripe.SetupIntentRetrieveParams, options?: Stripe.RequestOptions): Promise<Stripe.SetupIntent>
    cancel(id: string, params?: Stripe.SetupIntentCancelParams, options?: Stripe.RequestOptions): Promise<Stripe.SetupIntent>
  }
  /**
   * W11: a generated card's last four and brand, when the tap carries none (resolve-saved-card). W92o: every card a closed
   * account's customer still has at Stripe, listed and taken off (customer/closed-accounts.ts).
   */
  paymentMethods: {
    retrieve(id: string, params?: Stripe.PaymentMethodRetrieveParams, options?: Stripe.RequestOptions): Promise<Stripe.PaymentMethod>
    list(params: Stripe.PaymentMethodListParams, options?: Stripe.RequestOptions): Promise<Stripe.ApiList<Stripe.PaymentMethod>>
    detach(id: string, params?: Stripe.PaymentMethodDetachParams, options?: Stripe.RequestOptions): Promise<Stripe.PaymentMethod>
  }
  /** W11: the reader's connection token (getTerminalConnectionToken). */
  terminal: {
    connectionTokens: {
      create(params?: Stripe.Terminal.ConnectionTokenCreateParams, options?: Stripe.RequestOptions): Promise<Stripe.Terminal.ConnectionToken>
    }
    /** W131: the card reader driven from here (payments/card-reader.ts): found, asked for a card, read, and told to stop. */
    readers: {
      list(params?: Stripe.Terminal.ReaderListParams, options?: Stripe.RequestOptions): Promise<Stripe.ApiList<Stripe.Terminal.Reader>>
      retrieve(id: string, params?: Stripe.Terminal.ReaderRetrieveParams, options?: Stripe.RequestOptions): Promise<Stripe.Terminal.Reader | Stripe.Terminal.DeletedReader>
      processPaymentIntent(id: string, params: Stripe.Terminal.ReaderProcessPaymentIntentParams, options?: Stripe.RequestOptions): Promise<Stripe.Terminal.Reader>
      processSetupIntent(id: string, params: Stripe.Terminal.ReaderProcessSetupIntentParams, options?: Stripe.RequestOptions): Promise<Stripe.Terminal.Reader>
      cancelAction(id: string, params?: Stripe.Terminal.ReaderCancelActionParams, options?: Stripe.RequestOptions): Promise<Stripe.Terminal.Reader | Stripe.Terminal.DeletedReader>
    }
  }
  /** W131: Stripe's test-mode tap on a simulated reader. Only card-reader.ts's `presentTestCard` calls it, and only on a test key. */
  testHelpers: {
    terminal: {
      readers: {
        presentPaymentMethod(id: string, params?: Parameters<Stripe['testHelpers']['terminal']['readers']['presentPaymentMethod']>[1], options?: Stripe.RequestOptions): Promise<Stripe.Terminal.Reader>
      }
    }
  }
  refunds: {
    create(params: Stripe.RefundCreateParams, options?: Stripe.RequestOptions): Promise<Stripe.Refund>
    list(params: Stripe.RefundListParams, options?: Stripe.RequestOptions): Promise<Stripe.ApiList<Stripe.Refund>>
  }
  /**
   * W13: the membership's subscription. `cancel` and `retrieve` take request options (the order's time
   * limits); `list` finds an order's subscription by `metadata.order_id` (reconcile).
   */
  subscriptions: {
    create(params: Stripe.SubscriptionCreateParams, options?: Stripe.RequestOptions): Promise<Stripe.Subscription>
    retrieve(id: string, params?: Stripe.SubscriptionRetrieveParams, options?: Stripe.RequestOptions): Promise<Stripe.Subscription>
    /** W36: a step left after the database change (memberships/left.ts): a cancel date set or cleared, or the card it charges. */
    update(id: string, params?: Stripe.SubscriptionUpdateParams, options?: Stripe.RequestOptions): Promise<Stripe.Subscription>
    cancel(id: string, params?: Stripe.SubscriptionCancelParams, options?: Stripe.RequestOptions): Promise<Stripe.Subscription>
    list(params: Stripe.SubscriptionListParams, options?: Stripe.RequestOptions): Promise<Stripe.ApiList<Stripe.Subscription>>
  }
  /**
   * W47r: a past-due membership's open renewal invoice, read and paid from the desk ("Try the payment again now",
   * server/rules/memberships/retry-payment.ts). `pay` is sent once for a record, with the card named and a key from
   * the record; `retrieve` is what the press and reconcile read to find out how a payment ended. W94a (WQ255): `list`,
   * a membership's paid invoices, for the customer's payment history and receipts (customer/membership-payments.ts).
   */
  invoices: {
    retrieve(id: string, params?: Stripe.InvoiceRetrieveParams, options?: Stripe.RequestOptions): Promise<Stripe.Invoice>
    pay(id: string, params?: Stripe.InvoicePayParams, options?: Stripe.RequestOptions): Promise<Stripe.Invoice>
    list(params: Stripe.InvoiceListParams, options?: Stripe.RequestOptions): Promise<Stripe.ApiList<Stripe.Invoice>>
  }
  coupons: {
    create(params: Stripe.CouponCreateParams, options?: Stripe.RequestOptions): Promise<Stripe.Coupon>
    /** W13a: options too (the press's time limit, deleteCouponQuietly). */
    del(id: string, params?: Stripe.CouponDeleteParams, options?: Stripe.RequestOptions): Promise<Stripe.DeletedCoupon>
  }
  customers: {
    create(params: Stripe.CustomerCreateParams, options?: Stripe.RequestOptions): Promise<Stripe.Customer>
    update(id: string, params: Stripe.CustomerUpdateParams, options?: Stripe.RequestOptions): Promise<Stripe.Customer>
    search(params: Stripe.CustomerSearchParams, options?: Stripe.RequestOptions): Promise<Stripe.ApiSearchResult<Stripe.Customer>>
    /**
     * W89c2 (W89c review S6): a guest's Stripe customer, deleted once the undo has removed the record a website order's
     * T1 made for them (orders/made-customer-stripe.ts). A DELETE: Stripe takes no idempotency key, and a second delete
     * answers "No such customer", which counts as done.
     */
    del(id: string, params?: Stripe.CustomerDeleteParams, options?: Stripe.RequestOptions): Promise<Stripe.DeletedCustomer>
    /**
     * W32 (W13a review L1): a membership compensation puts back what the first invoice did to the customer's Stripe
     * balance, and lists the customer's balance transactions first so it is never done twice (membership.ts).
     */
    createBalanceTransaction(id: string, params: Stripe.CustomerCreateBalanceTransactionParams, options?: Stripe.RequestOptions): Promise<Stripe.CustomerBalanceTransaction>
    listBalanceTransactions(id: string, params?: Stripe.CustomerListBalanceTransactionsParams, options?: Stripe.RequestOptions): Promise<Stripe.ApiList<Stripe.CustomerBalanceTransaction>>
  }
  /**
   * W57 (G-plan 4.4): a membership plan's prices, and nothing else's (lead call L2). `create` under a key from the
   * plan's record (its price change, or the plan itself); `update` archives an old price (`active: false` only);
   * `list` finds a price a press made but never heard back about, by its product and `metadata`.
   */
  prices: {
    retrieve(id: string, params?: Stripe.PriceRetrieveParams, options?: Stripe.RequestOptions): Promise<Stripe.Price>
    create(params: Stripe.PriceCreateParams, options?: Stripe.RequestOptions): Promise<Stripe.Price>
    update(id: string, params: Stripe.PriceUpdateParams, options?: Stripe.RequestOptions): Promise<Stripe.Price>
    list(params: Stripe.PriceListParams, options?: Stripe.RequestOptions): Promise<Stripe.ApiList<Stripe.Price>>
  }
  /**
   * W57: a membership plan's Stripe product: made under a key from the plan, put on or off sale (`active` only), read,
   * and listed to find one a press made but never heard back about (`metadata.plan_id`).
   */
  products: {
    create(params: Stripe.ProductCreateParams, options?: Stripe.RequestOptions): Promise<Stripe.Product>
    update(id: string, params: Stripe.ProductUpdateParams, options?: Stripe.RequestOptions): Promise<Stripe.Product>
    retrieve(id: string, params?: Stripe.ProductRetrieveParams, options?: Stripe.RequestOptions): Promise<Stripe.Product>
    list(params: Stripe.ProductListParams, options?: Stripe.RequestOptions): Promise<Stripe.ApiList<Stripe.Product>>
  }
}

/** The API version every Stripe call in this repo uses. */
export const STRIPE_API_VERSION = '2026-07-29.dahlia'

// The limits live in limits.ts, which imports nothing from the SDK, so rule code can read them
// without loading this module (W10a: the replay's Stripe stand-in must be installed before it loads).
export { ORDER_STRIPE_LIMITS, READ_STRIPE_LIMITS, type StripeLimits } from './limits'

/** The mode a Stripe key is for, from its prefix (secret or restricted): true live, false test, null when it doesn't say. */
export function keyLivemode(secretKey: string): boolean | null {
  if (/^(sk|rk)_live_/.test(secretKey)) return true
  if (/^(sk|rk)_test_/.test(secretKey)) return false
  return null
}

/** With no limits given, the SDK's own defaults, as every caller before W10 had. */
export function createStripeClient(secretKey: string | undefined = process.env.STRIPE_SECRET_KEY, limits?: StripeLimits): StripeClient {
  if (!secretKey) throw new Error('STRIPE_SECRET_KEY is not configured.')
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    // Workers' runtime doesn't support the SDK's default Node socket client.
    httpClient: Stripe.createFetchHttpClient(),
    ...(limits ? { timeout: limits.timeoutMs, maxNetworkRetries: limits.networkRetries } : {}),
  })
  return Object.assign(stripe, { keyLivemode: keyLivemode(secretKey) })
}
