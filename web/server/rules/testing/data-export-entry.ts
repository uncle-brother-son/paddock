// Brief W92o3 (S6): the copy of their data made and sent as the Worker makes and sends it (email/compose.ts,
// email/resend.ts), for a customer with as many visits as asked: what data-export-memory.test.ts runs in Cloudflare's own
// runtime. Only the database's answers and Resend's are made up. Nothing in the app imports this.
import { resendSender } from '@/server/email/resend'
import type { HeldData } from '@/server/rules/customer/data-export'
import { dataFilesOf } from '@/server/rules/email/compose'

/** One visit: a session booked on the website and paid for by card, with the waiver signed for it. */
const visit = (n: number): { booking: HeldData['bookings'][number]; order: HeldData['orders'][number]; waiver: HeldData['waivers'][number] } => {
  const day = new Date(Date.UTC(2016, 0, 1 + n)).toISOString().slice(0, 10)
  return {
    booking: {
      name: 'Contrast Therapy',
      startsAt: `${day}T08:00:00+00:00`,
      endsAt: `${day}T09:30:00+00:00`,
      minutes: 90,
      type: 'public',
      band: 'Off-peak',
      people: 1,
      status: 'past',
      payBy: null,
      addOns: [],
      paid: { money: '20.00', credits: 0 },
    },
    order: {
      orderNumber: `PAD-${10_000 + n}`,
      placedOn: day,
      boughtAt: 'online',
      status: 'paid',
      items: [{ kind: 'booking', name: 'Contrast Therapy', count: 1, amount: '20.00', billing: null }],
      totalPaid: '20.00',
      promoCode: null,
      deliveredTo: null,
      card: { brand: 'visa', last4: '4242', wallet: null },
    },
    waiver: { waiver: 'club', signedFor: { name: 'Contrast Therapy', startsAt: `${day}T08:00:00+00:00` }, version: '2026-11-27T10:15:02Z', signedAt: `${day}T07:00:00+00:00` },
  }
}

const heldAfter = (visits: number): HeldData => {
  const all = Array.from({ length: visits }, (_, n) => visit(n))
  return {
    askedAt: '2026-11-10T09:00:00+00:00',
    details: { firstName: 'Mo', lastName: 'Member', email: 'mo@example.com', phone: null, dateOfBirth: '1985-05-05', address: null, savedCard: null, accountMadeOn: '2016-01-01' },
    preferences: { emailNews: false, textNews: false, textNewsSince: null, birthdayTreat: false, bookingReminders: true },
    memberships: [],
    passes: [],
    storeCredit: { balance: '0.00', history: [] },
    bookings: all.map((one) => one.booking),
    events: [],
    orders: all.map((one) => one.order),
    waivers: all.map((one) => one.waiver),
    contactMessages: [],
  }
}

const worker = {
  async fetch(request: Request): Promise<Response> {
    const attachments = await dataFilesOf(heldAfter(Number(new URL(request.url).searchParams.get('visits'))))
    let characters = 0
    const sender = resendSender({
      apiKey: 'none',
      fetch: async (_url, init) => {
        characters = String(init?.body).length
        return Response.json({ id: 'sent' })
      },
    })
    const { outcome } = await sender.send({ key: 'data_export:mo', from: 'The club <club@example.com>', replyTo: null, to: 'mo@example.com', subject: 'Your data', html: '', text: '', attachments })
    return Response.json({ outcome, megabytes: Math.round(characters / 1_000_000) })
  },
}
export default worker
