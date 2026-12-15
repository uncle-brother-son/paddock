import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as customerViewRoute } from '@/app/api/v1/customer/orders/[orderId]/route'
import { POST as guestViewRoute } from '@/app/api/v1/shop/orders/[orderId]/view/route'
import { orderViewOutputSchema, type OrderViewOutput } from '@/contracts'
import type { Db } from '@/server/db'
import { signLinkToken } from '@/server/http/link-token'
import { finishClosedAccounts } from '@/server/rules/customer/closed-accounts'
import { composeEmail } from '@/server/rules/email/compose'
import type { OutboxRow } from '@/server/rules/email/outbox'
import { closeAs, closeScene, desk, EMAIL_CONFIG, emailsGone, later, linesOf, membershipOver, MO, SAM, SECRET, SOAP_ORDER } from '@/server/rules/testing/close-account'
import { ID } from '@/server/rules/testing/replay/scenarios'
import { startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'

// Brief W92z2 (the W92z audit's N-closed-order-link). An order's emailed link lasts 400 days, and the order is kept when
// its customer closes their account, so the link still opens it. The record's address is then one nothing can be sent to
// (`closed-<id>@closed.invalid`, customer/close.ts), and the order read answered it as the customer's email: the
// confirmation page said the confirmation went there, and offered Create an account with it. Now the read gives no email
// for a closed customer, and the page leaves both out (components/checkout/Confirmation.stories.tsx).
//
// Here: the account closed through the website's own routes (testing/close-account.ts: the quote, the code from its
// email, the press), then the name taken off by the schedule's step, with the order read through its two routes each time.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
// The token here is the login's id.
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))
// The close's own emails stay owed until the test says they have gone.
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async () => null,
}))

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
})
afterAll(() => environment.stop())
beforeEach(() => void (holder.db = db))

type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
type Answer = { status: number; body: { ok: boolean; data?: OrderViewOutput; error?: { code: string; message: string } } }
const answered = async (response: Response): Promise<Answer> => ({ status: response.status, body: (await response.json()) as Answer['body'] })

/** The emailed link's read: the order's token in the body. */
const byLink = async (orderId: string): Promise<Answer> =>
  answered(
    await (guestViewRoute as Route)(
      new Request(`https://worker.test/api/v1/shop/orders/${orderId}/view`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: await signLinkToken('order', orderId, 400, SECRET) }),
      }),
      { params: Promise.resolve({ orderId }) }
    )
  )
/** The account's own read, signed in. */
const signedIn = async (orderId: string, as: string): Promise<Answer> =>
  answered(await (customerViewRoute as Route)(new Request(`https://worker.test/api/v1/customer/orders/${orderId}`, { method: 'GET', headers: { authorization: `Bearer ${as}` } }), { params: Promise.resolve({ orderId }) }))

const orderOf = (answer: Answer): NonNullable<OrderViewOutput['order']> => {
  if (answer.status !== 200 || !answer.body.data?.order) throw new Error(`The order wasn't read: ${JSON.stringify(answer.body)}`)
  return answer.body.data.order
}

/**
 * The club's "new order to fulfil" email for an order, as the sender would make it now: its first line, which says who
 * the order is from. The row is made here (a desk order writes none; a website order's can still be owed, or be tried
 * again, after its customer has closed their account).
 */
const clubsEmailSays = async (orderId: string): Promise<string | undefined> => {
  const row: OutboxRow = { id: crypto.randomUUID(), key: `staff_new_order:${orderId}`, kind: 'staff_new_order', order_id: orderId, subject_id: orderId, recipient: null, details: {}, attempts: 0, created_at: new Date().toISOString() }
  const made = await composeEmail(db, row, EMAIL_CONFIG)
  if (made.kind !== 'email') throw new Error(`No email was made: ${JSON.stringify(made)}`)
  expect(made.email.text).not.toMatch(/closed\.invalid|null|undefined/)
  return linesOf(made.email.text).find((line) => line.includes('has something to send or get ready'))
}

describe("W92z2 (N-closed-order-link): the order read gives no email for a customer whose account is closed", () => {
  it("an order's link after its customer closed their account: the order as before, with no email (never the record's made-up address, nor the one they had); another customer's order still has theirs", () =>
    closeScene(
      environment,
      async (context) => {
        // Mo's order, handed over (an order still to collect is in a close's way), and one of Sam's, who stays.
        const mos = (await desk(context, SOAP_ORDER)).orderId
        const sams = (await desk(context, { ...SOAP_ORDER, customerId: ID.customer })).orderId
        await db.query("UPDATE order_line_items SET fulfillment_status = 'fulfilled' WHERE order_id IN ($1, $2)", [mos, sams])

        // Before the close: the address the confirmation went to, by the link and signed in.
        const before = await byLink(mos)
        expect(orderOf(before).customer).toEqual({ firstName: 'Mo', email: 'mo@example.com' })
        expect(orderOf(await signedIn(mos, MO)).customer).toEqual({ firstName: 'Mo', email: 'mo@example.com' })
        const samsBefore = await byLink(sams)
        expect(orderOf(samsBefore).customer).toEqual({ firstName: 'Sam', email: 'sam@example.com' })
        // And the club's own email about the order names them with their address.
        expect(await clubsEmailSays(mos)).toMatch(/ from Mo[^()@]* \(mo@example\.com\) has something to send or get ready\.$/)

        expect((await closeAs(db)).status).toBe(200)
        const [record] = await db.query<{ email: string; closed: boolean }>('SELECT email, closed_at IS NOT NULL AS closed FROM customers WHERE id = $1::uuid', [ID.member])
        expect(record).toEqual({ email: `closed-${ID.member}@closed.invalid`, closed: true })

        // After it: the link still opens the order, the same in everything but the email, which is none.
        const after = await byLink(mos)
        expect(after.status).toBe(200)
        expect(after.body.data).toEqual({ ...before.body.data, order: { ...orderOf(before), customer: { firstName: 'Mo', email: null } } })
        expect(JSON.stringify(after.body)).not.toMatch(/closed\.invalid|mo@example\.com|@/)
        expect(orderViewOutputSchema.safeParse(after.body.data).success).toBe(true)
        // Their login reads nothing now (the record is closed: not linked), and no other customer's read changed.
        expect((await signedIn(mos, MO)).status).toBe(403)
        expect((await byLink(sams)).body.data).toEqual(samsBefore.body.data)
        expect(orderOf(await signedIn(sams, SAM)).customer).toEqual({ firstName: 'Sam', email: 'sam@example.com' })
        // The club's email, made now (a row still owed, or tried again): the name alone, no brackets and no address.
        expect(await clubsEmailSays(mos)).toMatch(/ from Mo[^()@]* has something to send or get ready\.$/)
        expect(await clubsEmailSays(sams)).toMatch(/ from Sam[^()@]* \(sam@example\.com\) has something to send or get ready\.$/)

        // Once the name is taken off too (the schedule's step, with nothing left to wait for): still no email. The record
        // then keeps neither address, only "closed" itself.
        await emailsGone(db)
        later(5 * 60)
        expect((await finishClosedAccounts(db, context.stripe, { requestId: 'w92z2-schedule' })).anonymised).toEqual([ID.member])
        const [left] = await db.query<{ email: string; closed_email: string | null }>('SELECT email, closed_email FROM customers WHERE id = $1::uuid', [ID.member])
        expect(left).toEqual({ email: `closed-${ID.member}@closed.invalid`, closed_email: null })
        const later2 = await byLink(mos)
        expect(orderOf(later2).customer).toEqual({ firstName: 'Closed', email: null })
        expect(JSON.stringify(later2.body)).not.toMatch(/closed\.invalid|mo@example\.com|@/)
        expect(await clubsEmailSays(mos)).toMatch(/ from Closed[^()@]* has something to send or get ready\.$/)
        expect((await byLink(sams)).body.data).toEqual(samsBefore.body.data)
      },
      membershipOver
    ))
})
