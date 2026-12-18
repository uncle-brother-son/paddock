// W90a: the checkout page's words. Figma's where it draws them (02 Designs - Stage 1 > Checkout; 05 Modules >
// Checkout), copied as typed. Words Figma doesn't give are marked "Not drawn" and listed in the W90a report for Wayne
// (WQ139: the lead drafts them, Wayne approves on the preview). The Worker's own words (a code that can't be used, a
// field it needs, a line left out) are shown as they come, never rewritten here.

export const CHECKOUT_COPY = {
  /** Not drawn: the page's one heading, for screen readers only (no frame draws a title). */
  pageTitle: 'Checkout',

  // --- Contact (ContactSection 947:2953)
  contact: 'Contact',
  haveAccount: 'Have an account?',
  logIn: 'Log in',
  logInOrCreate: 'Log in or create an account',
  checkoutAsGuest: 'Checkout as guest',
  email: 'Email',
  emailNews: 'Email me with news and offers',
  sentTo: (email: string): string => `Sent to ${email}`,
  change: 'Change',
  resend: 'Resend code',
  /** As the sign-in popup (Step=code resent). */
  resent: 'Code sent',
  loggedInAs: (name: string): string => `Logged in as ${name}`,
  notYou: 'Not you?',
  /** WQ140 (lead's draft, 29 Nov) in place of Figma's "To buy a membership or pass, ..." (attach only is not built). */
  emailOnFile: "This email already has an account. We've sent a 6-digit code to it. Enter it to carry on.",
  /** WQ131: a guest's name in Contact. Figma's field words (Wayne adds the fields to Figma). */
  firstName: 'First name',
  lastName: 'Last name',
  /** Not drawn: the code fields' name for a screen reader (as the sign-in popup's). */
  code: 'Sign-in code',
  /** Not drawn: what a screen reader hears while the email is checked or the code is sent or checked (WQ109). */
  checkingEmail: 'Checking your email',
  checkingCode: 'Checking your code',
  sendingCode: 'Sending your code',
  /** Not drawn: the arrows' names for a screen reader (login: as the sign-in popup's; a membership in the bag: the email check). */
  sendCode: 'Send code',
  emailContinue: 'Continue',

  // --- Delivery (DeliverySection 947:4303, AddressFields 956:17656, ShippingMethod 956:17754)
  delivery: 'Delivery',
  deliveryNote: 'Your products can be delivered or collected from The Paddock.',
  collect: 'Collect',
  deliver: 'Deliver',
  /** Figma's component; the Merch frame says "...any time during opening hours:". */
  pickUpFrom: 'You can pick up your order any time from:',
  /** Figma's words (the link). The club's address: Sanity's Site settings has no address to read yet (W90a report). */
  clubAddress: 'The Paddock, Old Town, Hebden Bridge, HX7 8SW',
  addressFirstName: 'First name',
  addressLastName: 'Last name',
  addressLine1: 'Address',
  addressLine2: 'Apartment, suite, etc. (optional)',
  city: 'Town or city',
  postcode: 'Postcode',
  country: 'United Kingdom',
  /** Not drawn: the fixed country field's name for a screen reader. */
  countryLabel: 'Country',
  mobile: 'Mobile number (optional)',
  textNews: 'Text me with news and offers',
  shippingMethod: 'Shipping method',
  shippingNeedsAddress: 'Enter your shipping address to view available shipping methods.',
  standard: 'Standard UK Delivery',
  express: 'Express UK Delivery',
  /** As the bag's postage row at nothing (lib/shop/bag-quote.ts). */
  free: 'Free',

  // --- A session booking or an event (SessionBookingSection 948:10779, EventBookingSection 948:10826, Message)
  attending: "I'm attending",
  you: 'You',
  guest: (n: number): string => `Guest ${n}`,
  attendee: (n: number): string => `Attendee ${n}`,
  removeGuest: 'Remove guest',
  removeAttendee: 'Remove attendee',
  dateOfBirth: 'Date of birth (DD/MM/YYYY)',
  over18Booking: 'I confirm that everyone attending this booking is 18 or over',
  over18Event: 'I confirm that everyone attending this event is 18 or over',
  addGuest: 'Add a guest',
  addAttendee: 'Add an attendee',
  /** Figma "Include a message to you booking": "you" is a slip (lead, 27 Nov: not to copy). */
  includeMessage: 'Include a message to your booking',
  message: 'Optional message',
  /** "08:00 - Thursday 12 November - Public - 2 people" */
  people: (n: number): string => (n === 1 ? '1 person' : `${n} people`),
  publicKind: 'Public',
  privateKind: 'Private',
  eventKind: 'Event',

  // --- Add a membership or pass (MembershipOfferSection 1157:18617)
  offer: 'Add a Membership or pass',
  noSelection: 'No Selection',
  membershipOption: (name: string, from: string): string => `${name} (From ${from})`,
  passOption: (name: string, price: string): string => `${name} (${price})`,
  /** Figma's words for a Core membership (W90a report: the 12.5% belongs in Sanity or the Worker). */
  coreNote: 'Core credits can’t be used on Peak or holiday sessions. You get 12.5% off Peak instead.',
  monthly: 'Monthly (2 month minimum)',
  yearly: 'Yearly (Includes Herd from day one)',
  passValidFor: (months: number): string => `This pass is valid for ${months} ${months === 1 ? 'month' : 'months'}`,
  /** Not drawn: the billing choice's name for a screen reader. */
  billing: 'Billing',

  // --- Payment (PaymentSection, PaymentMethods, AlternatePaymentMethods)
  payment: 'Payment',
  secure: 'All payments are secure and encrypted.',
  card: 'Card',
  newCard: 'New Card',
  applePay: 'Apple Pay',
  googlePay: 'Google Pay',
  savedCard: (last4: string): string => `Saved Card (•••• ${last4})`,
  cardNumber: 'Card number',
  expiry: 'Expiry (MM/YY)',
  securityCode: 'Security code',
  nameOnCard: 'Name on card',
  cardPostcode: 'Postcode',
  saveCard: 'Save this card for next time (Optional).',
  /**
   * Figma: "Pay with Apple Pay when you press Pay now". W90b (WQ128): Pay Now's place is the wallet's own button, so
   * the line names that. Not drawn: a draft for Wayne (he updates the line in Figma).
   */
  walletLine: (wallet: string): string => `Pay with ${wallet} using the button below`,
  nothingLeftTitle: 'Nothing left to pay',
  /** Figma's words; L22 (lead) would name gift cards too: Wayne's call (W90a report). */
  nothingLeft: 'Your credits and store credit cover this order, so no card is needed. Press Book now to confirm.',
  storeCredit: 'Store Credit',
  sessionPass: 'Session pass',
  membershipCredit: 'Membership credit',
  addOnCredit: 'Add-on credit',
  storeCreditAvailable: (amount: string): string => `${amount} available`,
  /**
   * WQ129: a credit row says what this order uses and what is left after it. Not drawn (Figma: "3/4 available this
   * month", "2/5 available"): the lead's draft from Figma's own words, for Wayne. W92c2 (WQ201): the add-on row adds
   * the bonus add-on credits left after it, when there are some ("1 used - 0/1 left this month + 2 bonus"); with a plan
   * that gives none and none of the period's own left, only the bonus ("1 used - 2 bonus left"). Not drawn: for Wayne.
   */
  creditUsed: (used: number, left: number | null, of: number | null, monthly: boolean, bonus = 0): string => {
    if (bonus > 0 && of === null && (left ?? 0) === 0) return `${used} used - ${bonus} bonus left`
    const after = left === null ? null : of === null ? `${left} left` : `${left}/${of} left`
    const plus = bonus > 0 ? ` + ${bonus} bonus` : ''
    return [`${used} used`, after === null ? null : `${after}${monthly ? ' this month' : ''}${plus}`].filter(Boolean).join(' - ')
  },
  /** Not drawn: the store credit stepper's name for a screen reader. */
  storeCreditAmount: 'Store credit to use',
  remainingToPay: (amount: string): string => `${amount} remaining to pay`,
  membershipAgreement: (today: string, recurring: string, billing: string, from: string, minimum: string): string =>
    `I agree to pay ${today} today and ${recurring} ${billing} from ${from} until I cancel${minimum}. `,
  membershipAgreementEnd: 'My card will be saved for renewals. Cancel any time from my account.',

  // --- CheckoutNotice (1166:11851)
  checkBeforePay: 'Please check the following before you pay:',
  paymentNotConfirmed: 'Your bank didn’t confirm the payment, so nothing has been charged. Please try again or use another card.',
  totalChanged: (total: string): string => `The total for your order has changed to ${total} since you opened checkout. Nothing has been charged. Please check your order and press Pay now again.`,

  // --- Confirm (ConfirmSection 950:12518)
  safetyStart: 'I understand that using the sauna and cold plunges involves certain risks and I agree to abide by all safety protocols as outlined in the ',
  /**
   * WQ162 (1 Dec, replaces WQ161): as the ConfirmSection component and every checkout frame draw it. It opens the
   * Health & Safety popup, whose title stays "Health & Safety" (WQ94, WQ156).
   */
  safetyLink: 'Sauna & Cold Plunge Disclaimer',
  safetyEnd: '. I acknowledge that failure to follow these guidelines may result in injury or health issues for which The Paddock Wellness Club cannot be held liable.',
  eventWaiverStart: 'I have read and accept the ',
  eventWaiverLink: 'Event Waiver',
  eventWaiverEnd: ' for myself.',
  termsStart: 'I agree to the ',
  termsLink: 'Terms & Conditions',
  termsEnd: '.',
  payNow: 'Pay Now',
  /** PaymentMethods Type=nothing says "Press Book now to confirm."; the plan names the button BOOK NOW. */
  bookNow: 'Book now',
  /** WQ153 (Wayne, 1 Dec): a membership with nothing to pay today (its card is only saved): the button reads JOIN NOW. */
  joinNow: 'Join Now',
  /** Not drawn (WQ109): what a screen reader hears while Pay works. */
  paying: 'Checking your order',
  /**
   * W90b2 (the W90b review's noticed 1). Not drawn: the press under the page's fault words when it couldn't learn who is
   * signed in (it asks again).
   */
  tryAgain: 'Try again',
  /**
   * W90c (W90b2 noticed 2; the lead's words). Not drawn: the checkout's first quote had no answer, so there is nothing
   * to draw under Contact yet. (It said the sign-in's sentence before.)
   */
  cannotOpen: 'We couldn’t open the checkout just now. Please try again.',

  // --- The page's own checks, in CheckoutNotice and under each field. Figma's samples where it draws them ("Please
  // accept the Terms & Conditions"); the field words are the Worker's own (checkout-words.ts), repeated here only for
  // the fields the quote doesn't check.
  own: {
    emailRequired: 'Enter an email address.',
    emailInvalid: 'Enter a valid email address.',
    /** W90d8 (WQ191, Wayne 4 Dec): not drawn; Wayne's words ("we've", as Contact's own message has it). */
    codeOwed: "Enter the 6-digit code we've sent to your email.",
    firstName: 'Enter a first name.',
    lastName: 'Enter a last name.',
    /** Figma's sample, as drawn. */
    terms: 'Please accept the Terms & Conditions',
    /** Not drawn. Names the link as it reads (WQ162). */
    safety: 'Please accept the Sauna & Cold Plunge Disclaimer',
    /** Not drawn. */
    eventWaiver: 'Please accept the Event Waiver',
    /** Not drawn. */
    membership: 'Please agree to the membership payments',
  },

  // --- Discount code or gift card (DiscountGiftCardField)
  codeField: 'Discount code or gift card',
  /** Not drawn: the arrow's name for a screen reader. */
  codeApply: 'Apply code',
  checkingDiscount: 'Checking code…',
  giftCardChip: (last4: string): string => `••••${last4}`,
  giftCardLine: (last4: string, used: string, left: string): string => `Gift card ••••${last4}: ${used} used - ${left} left on this card`,
  /** Not drawn: what a screen reader hears before a chip's words. */
  removeCode: 'Remove',
} as const

/**
 * W90b: the page's own words for paying. A refusal the Worker gives a reason for is shown in the Worker's words, never
 * these (lib/checkout/refusals.ts); these are for what the Worker can't say: the card's fields before anything is sent,
 * Stripe not there, no answer at all, an answer the page can't read. None is drawn in Figma: drafts for Wayne (WQ139).
 */
export const PAYMENT_WORDS = {
  // --- The card's fields, checked before Pay is sent (Stripe's own words show while a field holds something wrong).
  cardNumber: 'Enter your card number.',
  cardExpiry: 'Enter your card’s expiry date.',
  cardCvc: 'Enter your card’s security code.',
  cardName: 'Enter the name on your card.',
  cardPostcode: 'Enter your card’s postcode.',
  /** Stripe's script couldn't be loaded, or its key isn't set: no card can be taken, and no order is placed. */
  cardUnavailable: 'Card payments aren’t available just now. Please try again in a moment.',
  /** The wallet's sheet closed without Stripe taking what it gave (no order was placed). */
  walletFailed: 'We couldn’t take payment from your wallet. Nothing has been charged. Please try again or use a card.',
  /**
   * W90d3. Not drawn (a draft for Wayne): the wallet the customer was paying with has no button of its own after all
   * (it drew nothing, Stripe says the wallet can no longer be used here, or it didn't load), so the way to pay has
   * gone back to a card. Above Pay, until they choose a way to pay or press Pay. `wallet`: "Apple Pay" or "Google Pay".
   */
  walletGone: (wallet: string): string => `${wallet} isn’t available just now. Nothing has been charged. Please pay by card instead.`,
  // --- The press.
  /**
   * The order route gave no answer (the press is kept, to send again as it was). W90c (W90b2 noticed 1): it no longer
   * says nothing has been charged: an order with nothing left for a card may have gone through, its answer lost.
   */
  noAnswer: 'We couldn’t reach the checkout just now. Please try again.',
  /** W90c (the lead's words, 1 Dec): Pay pressed while another tab of this browser is placing or settling an order. */
  otherTab: 'You’re already paying in another tab.',
  /** Turnstile gave no token, so nothing was sent. */
  securityCheck: 'We couldn’t run the security check just now. Please try again.',
  /** A signed-in customer's login has ended, found before anything is sent (W90b2, S1: the only time this is said). */
  signInAgain: 'Please log in again to carry on. Nothing has been charged.',
  /**
   * W90b2 (S2): something of a signed-in customer's is kept in this browser (an order not yet settled, or a press that
   * had no answer) and nobody is signed in to ask about it. It may have been paid, so this never says nothing was charged.
   */
  logInAgain: 'Please log in again to carry on.',
  /** A refusal with no reason the page knows. */
  cannotPlace: 'We couldn’t place your order. Nothing has been charged. Please check your order and try again, or get in touch.',
  /** An answer the page can't read: it can't say whether the order was placed. */
  unclear: 'Something went wrong and we can’t tell whether your order went through. Please check your email before trying again.',
  // --- How the payment ended, when the Worker's settle gave no words of its own.
  /** Figma's CheckoutNotice, Type=payment not confirmed. */
  notPaid: CHECKOUT_COPY.paymentNotConfirmed,
  /**
   * W90d2 (WQ174; Wayne, 2 Dec). Not drawn: the notice above Pay when the bank refused the card (a decline, a wrong
   * security code: Stripe's own line for it stands under the card's fields). "Your bank didn’t confirm the payment…"
   * (above, and the Worker's settle) is for a payment that never got as far as a refusal: 3D Secure not completed.
   */
  cardRefused: 'Nothing has been charged. Please try again or use another card.',
  /** As the Worker's own (server/rules/orders/website-words.ts, `SETTLE_WORDS.pending`). */
  stillConfirming: 'Your payment is still being confirmed. We’ll email you as soon as it’s done. You won’t be charged twice.',
} as const

/**
 * W90a2: what each field's ⓘ says (components/ui/InfoNote.tsx). Not drawn: the lead's words, which Wayne approves on the
 * preview (WQ139); each name is the button's, for a screen reader.
 */
export const INFO_NOTES = {
  email: { name: 'About email', words: 'We’ll send your confirmation and any booking updates here.' },
  /** W90a3: a guest's Email, each guest after the account holder (the lead's words, W90a2 needs-decision 1). */
  guestEmail: { name: 'About guest email', words: 'We’ll email them a link to sign the waiver before their session.' },
  mobile: { name: 'About mobile number', words: 'Only used if we need to reach you about your booking.' },
  dateOfBirth: { name: 'About date of birth', words: 'Everyone using the sauna and cold plunges must be 18 or over. We only ask once.' },
  securityCode: { name: 'About security code', words: 'The 3 digits on the back of your card (4 on the front for American Express).' },
  /** W92e2 (WQ205, Wayne's words): the country field's, at the checkout and on the account's address form. */
  country: { name: 'About country', words: 'We deliver in the UK only.' },
} as const
