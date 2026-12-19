// New in W66 (H-plan 4.3, H7; Wayne's Q57, 22 Nov; lead calls L2, L-H6): Sanity's webhook writes on the Worker's own
// database connection, in place of Supabase's client and the service-role key.
//
// Sanity owns an item's content (name, picture, a product's category, an event's extra waiver); Postgres owns its
// prices, stock and whether it is on sale. Until W66 the route (app/api/sanity/webhook/route.ts) wrote each document
// through supabase-js, inserted a new item ON SALE with no price, made or renamed a Stripe product for every kind, and
// took a deleted item off sale with no record of who did it. Now:
// - One transaction per document: the row made or brought up to date in one statement (`ON CONFLICT` on the item's
//   Sanity id, which is unique on each table, so two deliveries of one new document can't make two rows).
// - Q57: a new row arrives OFF sale, whatever its kind. Staff set its prices in the staff app and put it on sale there
//   (an event always arrived off sale, as before). Nothing here ever puts an item on sale.
// - L2: no Stripe product is made or renamed for a service type, product, add-on, pass type or gift card type (nothing
//   has read one since W55; the Worker charges its own quote). Their old `stripe_product_id` columns are left as they
//   are. Membership plans as before (L-H6): a product made for a plan that has none, its name and picture sent again
//   on every publish, now on the Worker's Stripe client, after the row's transaction (never inside it), and the new
//   product made under a key from the plan's id, so a second delivery (or a retry) can't make a second product.
//   W66a (W66 review F2): the create sends only the name and the metadata, and the name and picture are then sent as an
//   update; a create Stripe refuses because the name has changed since the first send (`idempotency_error`) means the
//   first one was made, so it is looked up by its `sanity_id` and renamed.
//   A Stripe failure is logged and the document still answered 200, as before: the next publish makes or renames it.
// - A delete takes the item off sale (never a row delete, as before), in one transaction with an audit row by the
//   system as `sanity`: `catalog.active_set` for the five item kinds (as the staff app's switch writes), and
//   `event.active_set` for an event. A plan goes off sale only through the plan rule's own switch (plans.ts,
//   takePlanOffSale): refused while a price change on the plan is open, and then logged, answered 200 and recorded
//   (`catalog.sanity_delete_refused`). W66a (F6): an item (or plan) already off sale is left as it is, with
//   no row of its own: a delete delivered again, or of something staff took off sale first, writes nothing.
//   W70a (the W70 audit's L2; H-plan 4.3): that refusal is a line on the Orders page's list (sanityDeletesListed, read
//   by stuck-list.ts), one a plan, until the plan is taken off sale or a person presses Mark sorted (sortSanityDelete,
//   the manual close's `sanity_delete`).
// W72a (Wayne's WQ7; the lead's design, 24 Nov 2026): product categories are documents in Sanity (`productCategory`),
// and each has a row here (`product_categories`, migration 035), made and brought up to date by its publish
// (syncSanityCategory). A product's row holds its category's Sanity id, never a word or a title, so a renamed category
// is one row's change. A category deleted in Sanity has its row deleted, unless a product row still names it: then the
// row is left and the delivery says why (Sanity itself refuses to delete a category a published product points to, so
// this is a delete that reached here out of order, or a product row behind its document). No audit row for either: a
// category row is a copy of Sanity's content, as an item's name is, and nothing staff set is lost with it.
import 'server-only'
import Stripe from 'stripe'
import { audit, type AuditEntry } from '@/server/audit'
import type { Db, Queryable, Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { stripeIdempotencyKey } from '@/server/http/idempotency'
import type { StepBy } from '@/server/rules/memberships/left'
import type { StripeClient } from '@/server/stripe/client'
import { PLAN_STUCK_WORDS } from './plan-failure-messages'
import { everyPage, PLAN_ENTITY } from './plan-stripe'
import { takePlanOffSale } from './plans'

/** Who a Sanity write is by: the system, named `sanity` (audit_log's actor types are staff, customer and system). */
export const SANITY_ACTOR = { type: 'system', id: 'sanity' } as const

/** A Sanity document type this webhook keeps a row for. */
export type SanityKind = 'serviceType' | 'product' | 'addon' | 'membershipPlan' | 'sessionPassType' | 'giftCardType' | 'event'

/** The fields of a document as Sanity sends them, already turned into the row's (the route does that). */
export interface SanityMirror {
  name: string
  thumbnailUrl: string | null
  /**
   * Products and add-ons only. Absent: the row's category is left as it is (as the client's update left it). A
   * product's is its category document's Sanity id (W72a: `product_categories.sanity_category_id`); an add-on's is one
   * of its three words, as before.
   */
  category?: string | null
  /**
   * Add-ons only. W124 (WQ430): the document's place in the Studio's draggable list (its `orderRank`, `addons.sort_rank`,
   * migration 059). None on the document: the row's is left as it is.
   */
  sortRank?: string | null
  /** Events only. */
  hasExtraWaiver?: boolean
  extraWaiverVersion?: string | null
  /**
   * Events only. W90d4 (WQ178): the event's switch "Needs the Sauna & Cold Plunge Disclaimer" (`events.needs_disclaimer`,
   * migration 041). Only an explicit `false` turns it off: an event with no word about it (every event published before
   * the switch existed) asks for the disclaimer.
   */
  needsDisclaimer?: boolean
}

// Each statement is a literal per kind: no table or column name is ever built from what Sanity sends.
/** Make or bring up to date, by the document's id. `created`: this call made the row. */
const UPSERT_SQL: Readonly<Record<Exclude<SanityKind, 'product' | 'addon' | 'event'>, string>> = {
  serviceType: `INSERT INTO service_types (sanity_service_type_id, name, thumbnail_url, active) VALUES ($1, $2, $3, false)
    ON CONFLICT (sanity_service_type_id) DO UPDATE SET name = EXCLUDED.name, thumbnail_url = EXCLUDED.thumbnail_url, updated_at = now()
    RETURNING id, (xmax = 0) AS created, stripe_product_id`,
  membershipPlan: `INSERT INTO membership_plans (sanity_plan_id, name, thumbnail_url, active) VALUES ($1, $2, $3, false)
    ON CONFLICT (sanity_plan_id) DO UPDATE SET name = EXCLUDED.name, thumbnail_url = EXCLUDED.thumbnail_url, updated_at = now()
    RETURNING id, (xmax = 0) AS created, stripe_product_id`,
  sessionPassType: `INSERT INTO session_pass_types (sanity_pass_type_id, name, thumbnail_url, active) VALUES ($1, $2, $3, false)
    ON CONFLICT (sanity_pass_type_id) DO UPDATE SET name = EXCLUDED.name, thumbnail_url = EXCLUDED.thumbnail_url, updated_at = now()
    RETURNING id, (xmax = 0) AS created, stripe_product_id`,
  giftCardType: `INSERT INTO gift_card_types (sanity_gift_card_type_id, name, thumbnail_url, active) VALUES ($1, $2, $3, false)
    ON CONFLICT (sanity_gift_card_type_id) DO UPDATE SET name = EXCLUDED.name, thumbnail_url = EXCLUDED.thumbnail_url, updated_at = now()
    RETURNING id, (xmax = 0) AS created, stripe_product_id`,
}
const UPSERT_WITH_CATEGORY_SQL: Readonly<Record<'product' | 'addon', string>> = {
  product: `INSERT INTO products (sanity_product_id, name, category, thumbnail_url, active) VALUES ($1, $2, $3, $4, false)
    ON CONFLICT (sanity_product_id) DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category, thumbnail_url = EXCLUDED.thumbnail_url, updated_at = now()
    RETURNING id, (xmax = 0) AS created, stripe_product_id`,
  addon: `INSERT INTO addons (sanity_addon_id, name, category, thumbnail_url, sort_rank, active) VALUES ($1, $2, $3, $4, $5, false)
    ON CONFLICT (sanity_addon_id) DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category, thumbnail_url = EXCLUDED.thumbnail_url,
      sort_rank = COALESCE(EXCLUDED.sort_rank, addons.sort_rank), updated_at = now()
    RETURNING id, (xmax = 0) AS created, stripe_product_id`,
}
const UPSERT_KEEPING_CATEGORY_SQL: Readonly<Record<'product' | 'addon', string>> = {
  product: `INSERT INTO products (sanity_product_id, name, thumbnail_url, active) VALUES ($1, $2, $3, false)
    ON CONFLICT (sanity_product_id) DO UPDATE SET name = EXCLUDED.name, thumbnail_url = EXCLUDED.thumbnail_url, updated_at = now()
    RETURNING id, (xmax = 0) AS created, stripe_product_id`,
  addon: `INSERT INTO addons (sanity_addon_id, name, thumbnail_url, sort_rank, active) VALUES ($1, $2, $3, $4, false)
    ON CONFLICT (sanity_addon_id) DO UPDATE SET name = EXCLUDED.name, thumbnail_url = EXCLUDED.thumbnail_url,
      sort_rank = COALESCE(EXCLUDED.sort_rank, addons.sort_rank), updated_at = now()
    RETURNING id, (xmax = 0) AS created, stripe_product_id`,
}
const UPSERT_EVENT_SQL = `INSERT INTO events (sanity_event_id, name, thumbnail_url, has_extra_waiver, extra_waiver_version, needs_disclaimer, active)
    VALUES ($1, $2, $3, $4::boolean, $5, $6::boolean, false)
    ON CONFLICT (sanity_event_id) DO UPDATE SET name = EXCLUDED.name, thumbnail_url = EXCLUDED.thumbnail_url, has_extra_waiver = EXCLUDED.has_extra_waiver,
      extra_waiver_version = EXCLUDED.extra_waiver_version, needs_disclaimer = EXCLUDED.needs_disclaimer, updated_at = now()
    RETURNING id, (xmax = 0) AS created, NULL::text AS stripe_product_id`

// --- Product categories (W72a)

/** What a deleted category's answer and the route's log call it. */
export const CATEGORY_ENTITY = 'product_category'

/** A `productCategory` document's fields, as its row has them. `sortOrder`: the document's Order, or null when it has none. */
export interface SanityCategory {
  title: string
  sortOrder: number | null
}

/** Make or bring up to date, by the document's id (the table's key, so two deliveries of one new category make one row). */
const UPSERT_CATEGORY_SQL = `INSERT INTO product_categories (sanity_category_id, title, sort_order) VALUES ($1, $2, $3::integer)
    ON CONFLICT (sanity_category_id) DO UPDATE SET title = EXCLUDED.title, sort_order = EXCLUDED.sort_order, updated_at = now()
    RETURNING (xmax = 0) AS created`
const FIND_CATEGORY_SQL = 'SELECT sanity_category_id FROM product_categories WHERE sanity_category_id = $1 FOR UPDATE'
const PRODUCTS_IN_CATEGORY_SQL = 'SELECT count(*)::int AS products FROM products WHERE category = $1'
const DELETE_CATEGORY_SQL = 'DELETE FROM product_categories WHERE sanity_category_id = $1'

/**
 * A published category: its row made or brought up to date, in one statement. No product row is written: each holds
 * the category's id, so a new title shows wherever the category is read. Throws when the database refuses it (a
 * category with no title), so the route answers 500 and Sanity sends it again.
 */
export async function syncSanityCategory(db: Db, documentId: string, category: SanityCategory): Promise<{ created: boolean }> {
  const [row] = await db.transaction((tx) => tx.query<{ created: boolean }>(UPSERT_CATEGORY_SQL, [documentId, category.title, category.sortOrder]))
  if (!row) throw new Error(`The category row for Sanity document ${documentId} was neither made nor updated.`)
  return { created: row.created === true }
}

/** The plan's product, written only while the row still has none (a staff press may have set one meanwhile). */
const SET_PLAN_PRODUCT_SQL = 'UPDATE membership_plans SET stripe_product_id = $1 WHERE id = $2::uuid AND stripe_product_id IS NULL'

/** Where a deleted document's row may be, in the order the route always looked (a delete carries no type). */
const DELETE_TABLES: ReadonlyArray<{ table: string; findSql: string; offSql: string; entity: string; action: string }> = [
  { table: 'service_types', findSql: 'SELECT id, active FROM service_types WHERE sanity_service_type_id = $1 FOR UPDATE', offSql: 'UPDATE service_types SET active = false, updated_at = now() WHERE id = $1::uuid', entity: 'service_type', action: 'catalog.active_set' },
  { table: 'products', findSql: 'SELECT id, active FROM products WHERE sanity_product_id = $1 FOR UPDATE', offSql: 'UPDATE products SET active = false, updated_at = now() WHERE id = $1::uuid', entity: 'product', action: 'catalog.active_set' },
  { table: 'addons', findSql: 'SELECT id, active FROM addons WHERE sanity_addon_id = $1 FOR UPDATE', offSql: 'UPDATE addons SET active = false, updated_at = now() WHERE id = $1::uuid', entity: 'addon', action: 'catalog.active_set' },
  { table: 'membership_plans', findSql: 'SELECT id, active FROM membership_plans WHERE sanity_plan_id = $1', offSql: '', entity: PLAN_ENTITY, action: 'plan.active_set' },
  { table: 'session_pass_types', findSql: 'SELECT id, active FROM session_pass_types WHERE sanity_pass_type_id = $1 FOR UPDATE', offSql: 'UPDATE session_pass_types SET active = false, updated_at = now() WHERE id = $1::uuid', entity: 'session_pass_type', action: 'catalog.active_set' },
  { table: 'gift_card_types', findSql: 'SELECT id, active FROM gift_card_types WHERE sanity_gift_card_type_id = $1 FOR UPDATE', offSql: 'UPDATE gift_card_types SET active = false, updated_at = now() WHERE id = $1::uuid', entity: 'gift_card_type', action: 'catalog.active_set' },
  { table: 'events', findSql: 'SELECT id, active FROM events WHERE sanity_event_id = $1 FOR UPDATE', offSql: 'UPDATE events SET active = false, updated_at = now() WHERE id = $1::uuid', entity: 'event', action: 'event.active_set' },
]

/**
 * The audit action a Sanity delete of a plan records when the plan rule keeps the plan on sale. W70a: its row is the
 * line on the Orders page's list; a person's Mark sorted writes another with `state: 'sorted'` naming it.
 */
export const SANITY_DELETE_REFUSED_ACTION = 'catalog.sanity_delete_refused'

export interface SanityOptions {
  /** This delivery's own id (the route makes one): every audit row it writes carries it. */
  requestId: string
  /** The Worker's Stripe client, asked for only for a membership plan. */
  stripe: () => StripeClient
}

export interface SyncedDocument {
  kind: SanityKind
  id: string
  created: boolean
  /** Membership plans only: what was done with the plan's Stripe product. */
  planProduct?: 'made' | 'renamed' | 'failed'
}

type Upserted = { id: string; created: boolean; stripe_product_id: string | null }

async function upsert(tx: Tx, kind: SanityKind, documentId: string, mirror: SanityMirror): Promise<Upserted> {
  let rows: Upserted[]
  if (kind === 'product' || kind === 'addon') {
    // W124: only an add-on's statements take its place in the list.
    const rank = kind === 'addon' ? [mirror.sortRank ?? null] : []
    rows = 'category' in mirror
      ? await tx.query<Upserted>(UPSERT_WITH_CATEGORY_SQL[kind], [documentId, mirror.name, mirror.category ?? null, mirror.thumbnailUrl, ...rank])
      : await tx.query<Upserted>(UPSERT_KEEPING_CATEGORY_SQL[kind], [documentId, mirror.name, mirror.thumbnailUrl, ...rank])
  } else if (kind === 'event') {
    rows = await tx.query<Upserted>(UPSERT_EVENT_SQL, [documentId, mirror.name, mirror.thumbnailUrl, mirror.hasExtraWaiver === true, mirror.extraWaiverVersion ?? null, mirror.needsDisclaimer !== false])
  } else {
    rows = await tx.query<Upserted>(UPSERT_SQL[kind], [documentId, mirror.name, mirror.thumbnailUrl])
  }
  const [row] = rows
  if (!row) throw new Error(`The ${kind} row for Sanity document ${documentId} was neither made nor updated.`)
  return row
}

/** The product's name and picture as the document has them now (no picture: none in Stripe either). */
const shownAs = (mirror: SanityMirror): { name: string; images: string[] } => ({ name: mirror.name, images: mirror.thumbnailUrl ? [mirror.thumbnailUrl] : [] })

/** Stripe's refusal of a key sent again with other parameters: whatever the key was first sent with was run. */
const isIdempotencyError = (err: unknown): boolean => err instanceof Stripe.errors.StripeIdempotencyError

/**
 * A plan's Stripe product, for a plan whose row has none (Stripe away when it was first published, or its answer or
 * the row's write lost). Made under a key from the plan's id with parameters that don't follow the picture: the name
 * and the metadata only, so a second send (a delivery sent again, a retry, a new picture) gets the product made the
 * first time. A changed name within the 24 hours Stripe keeps the key is refused `idempotency_error`: the first send
 * went through, so its product is found by `metadata.sanity_id` (the newest; Stripe lists newest first) and used.
 */
async function makePlanProduct(stripe: StripeClient, planId: string, documentId: string, name: string): Promise<string> {
  try {
    const made = await stripe.products.create({ name, active: true, metadata: { sanity_id: documentId, type: 'membership_plan' } }, { idempotencyKey: stripeIdempotencyKey(planId, 'sanity-plan-product') })
    return made.id
  } catch (err) {
    if (!isIdempotencyError(err)) throw err
    const products = await everyPage<Stripe.Product>((after) => stripe.products.list({ limit: 100, ...(after ? { starting_after: after } : {}) }))
    const found = products.find((product) => product.metadata?.['sanity_id'] === documentId)
    if (!found) throw err
    return found.id
  }
}

/**
 * A published document: its row made (off sale, Q57) or brought up to date, in one transaction. For a membership plan,
 * then its Stripe product (after the transaction): made under a key from the plan's id when the row has none, and its
 * name and picture sent (W66a). Throws when the database fails, so the route answers 500 and Sanity sends it again.
 */
export async function syncSanityDocument(db: Db, kind: SanityKind, documentId: string, mirror: SanityMirror, options: SanityOptions): Promise<SyncedDocument> {
  const row = await db.transaction((tx) => upsert(tx, kind, documentId, mirror))
  const synced: SyncedDocument = { kind, id: row.id, created: row.created === true }
  if (kind !== 'membershipPlan') return synced
  try {
    const stripe = options.stripe()
    if (row.stripe_product_id) {
      await stripe.products.update(row.stripe_product_id, shownAs(mirror))
      return { ...synced, planProduct: 'renamed' }
    }
    // Self-heals a plan whose product was never made (Stripe away at the time), as before. The row is given the product
    // before its name and picture are sent, so a failed rename is put right by the next publish.
    const productId = await makePlanProduct(stripe, row.id, documentId, mirror.name)
    await db.query(SET_PLAN_PRODUCT_SQL, [productId, row.id])
    await stripe.products.update(productId, shownAs(mirror))
    return { ...synced, planProduct: 'made' }
  } catch (err) {
    // As before: the row stands, and the next publish makes or renames the product.
    console.error(`Error syncing the Stripe product of membership plan ${row.id} (Sanity ${documentId}):`, err instanceof Error ? err.message : err)
    return { ...synced, planProduct: 'failed' }
  }
}

export type SanityDeleted =
  | { found: false }
  | { found: true; entity: string; id: string; wasActive: boolean }
  | { found: true; entity: typeof PLAN_ENTITY; id: string; refused: 'price_change_open'; message: string }
  /** W72a: a category. `deleted`: its row is gone. `in_use`: `products` product rows still name it, so it is left. */
  | { found: true; entity: typeof CATEGORY_ENTITY; id: string; category: 'deleted' }
  | { found: true; entity: typeof CATEGORY_ENTITY; id: string; category: 'in_use'; products: number }

/**
 * A deleted (or unpublished) document: its row taken off sale, whichever table holds it, with an audit row by the
 * system as `sanity`; one transaction. W66a (F6): one already off sale (a delete delivered again, or staff took it off
 * first) is answered as found, with nothing written. A plan through the plan rule's switch (takePlanOffSale), which
 * keeps it on sale while a price change is open: that refusal is recorded for the lead and answered, never thrown. Any
 * other failure throws, so the route answers 500 and Sanity sends it again.
 * W72a: a category (looked for last; a delete carries no type) has its row deleted, under the row's lock, unless a
 * product row still names it: then nothing is written and the answer says how many do.
 */
export async function takeSanityDocumentOffSale(db: Db, documentId: string, options: SanityOptions): Promise<SanityDeleted> {
  const by: StepBy = { actor: { ...SANITY_ACTOR }, requestId: options.requestId }
  const found = await db.transaction(async (tx): Promise<SanityDeleted | { plan: string; wasActive: boolean }> => {
    for (const where of DELETE_TABLES) {
      const [row] = await tx.query<{ id: string; active: boolean | null }>(where.findSql, [documentId])
      if (!row) continue
      if (row.active !== true) return { found: true, entity: where.entity, id: row.id, wasActive: false }
      if (where.entity === PLAN_ENTITY) return { plan: row.id, wasActive: true }
      await tx.query(where.offSql, [row.id])
      await audit.record(tx, {
        actorType: SANITY_ACTOR.type,
        actorId: SANITY_ACTOR.id,
        action: where.action,
        entityType: where.entity,
        entityId: row.id,
        requestId: options.requestId,
        details: { before: { id: row.id, active: true }, after: { id: row.id, active: false }, key: null, sanityDocumentId: documentId, why: 'sanity_delete' },
      })
      return { found: true, entity: where.entity, id: row.id, wasActive: true }
    }
    const [category] = await tx.query<{ sanity_category_id: string }>(FIND_CATEGORY_SQL, [documentId])
    if (!category) return { found: false }
    const [named] = await tx.query<{ products: number }>(PRODUCTS_IN_CATEGORY_SQL, [documentId])
    const products = Number(named?.products ?? 0)
    if (products > 0) return { found: true, entity: CATEGORY_ENTITY, id: documentId, category: 'in_use', products }
    await tx.query(DELETE_CATEGORY_SQL, [documentId])
    return { found: true, entity: CATEGORY_ENTITY, id: documentId, category: 'deleted' }
  })
  if (!('plan' in found)) return found
  const planId = found.plan
  try {
    await takePlanOffSale(db, planId, { by, key: null, stripe: options.stripe, timing: undefined })
    return { found: true, entity: PLAN_ENTITY, id: planId, wasActive: found.wasActive }
  } catch (err) {
    const reason = err instanceof ApiError ? (err.details as { reason?: unknown } | undefined)?.reason : undefined
    if (reason !== 'price_change_open') throw err
    const message = err instanceof Error ? err.message : String(err)
    await db.transaction((tx) =>
      audit.record(tx, { actorType: SANITY_ACTOR.type, actorId: SANITY_ACTOR.id, action: SANITY_DELETE_REFUSED_ACTION, entityType: PLAN_ENTITY, entityId: planId, requestId: options.requestId, details: { sanityDocumentId: documentId, reason, message } })
    )
    console.error(`Sanity deleted membership plan ${planId} (${documentId}), but it stays on sale: ${message}`)
    return { found: true, entity: PLAN_ENTITY, id: planId, refused: 'price_change_open', message }
  }
}

// --- The Orders page's line (W70a; the W70 audit's L2, H-plan 4.3)

/**
 * The refused deletes still to deal with, oldest first: each plan's newest refusal, while the plan is on sale, it has
 * not been taken off sale since (by anyone: `plan.active_set`), and nobody has marked it sorted.
 */
const DELETES_LISTED_SQL = `
SELECT r.id::text AS refusal_id, r.at, r.entity_id AS plan_id, r.details->>'sanityDocumentId' AS document_id, p.name AS plan_name
FROM audit_log r
JOIN membership_plans p ON p.id::text = r.entity_id AND p.active
WHERE r.action = '${SANITY_DELETE_REFUSED_ACTION}' AND r.entity_type = '${PLAN_ENTITY}' AND r.details->>'state' IS DISTINCT FROM 'sorted'
  AND NOT EXISTS (
    SELECT 1 FROM audit_log n
    WHERE n.action = '${SANITY_DELETE_REFUSED_ACTION}' AND n.entity_type = '${PLAN_ENTITY}' AND n.entity_id = r.entity_id
      AND n.details->>'state' IS DISTINCT FROM 'sorted' AND (n.at, n.id) > (r.at, r.id)
  )
  AND NOT EXISTS (
    SELECT 1 FROM audit_log s
    WHERE s.action = '${SANITY_DELETE_REFUSED_ACTION}' AND s.entity_type = '${PLAN_ENTITY}' AND s.entity_id = r.entity_id
      AND s.details->>'state' = 'sorted' AND s.details->>'refusalId' = r.id::text
  )
  AND NOT EXISTS (
    SELECT 1 FROM audit_log o
    WHERE o.action = 'plan.active_set' AND o.entity_type = '${PLAN_ENTITY}' AND o.entity_id = r.entity_id
      AND o.details->'after'->>'active' = 'false' AND o.at >= r.at
  )
ORDER BY r.at, r.id`

/** One refusal (`$1`, its row's id): its plan, and whether a person has marked it sorted. */
const REFUSAL_SQL = `
SELECT r.entity_id AS plan_id, r.details->>'sanityDocumentId' AS document_id,
       EXISTS (SELECT 1 FROM audit_log s WHERE s.action = r.action AND s.entity_type = r.entity_type AND s.entity_id = r.entity_id
               AND s.details->>'state' = 'sorted' AND s.details->>'refusalId' = r.id::text) AS sorted
FROM audit_log r
WHERE r.action = '${SANITY_DELETE_REFUSED_ACTION}' AND r.entity_type = '${PLAN_ENTITY}' AND r.details->>'state' IS DISTINCT FROM 'sorted' AND r.id::text = $1`

export interface SanityDeleteListed {
  /** The refusal's own audit row: the line's id. */
  refusalId: string
  planId: string
  planName: string | null
  documentId: string | null
  at: string
  words: string
}

/** Every plan deleted in Sanity that a price change kept on sale here: the stuck list's. */
export async function sanityDeletesListed(db: Queryable): Promise<SanityDeleteListed[]> {
  const rows = await db.query<{ refusal_id: string; at: string | Date; plan_id: string; document_id: string | null; plan_name: string | null }>(DELETES_LISTED_SQL)
  return rows.map((row) => ({
    refusalId: row.refusal_id,
    planId: row.plan_id,
    planName: row.plan_name,
    documentId: row.document_id,
    at: (row.at instanceof Date ? row.at : new Date(row.at)).toISOString(),
    words: PLAN_STUCK_WORDS.sanityDeleteKept(row.plan_name ?? 'a plan'),
  }))
}

export type SortedSanityDelete = { closed: true; alreadyClosed?: true } | { closed: false; reason: 'not_listed' }

/**
 * Mark sorted on one of those lines (the manual close, close-stuck.ts; Issue refunds, checked by its route): one
 * `sorted` row with the reason, and `closeRow`, the close's own `order.close` row, in one transaction under the plan's
 * lock. The plan is not changed and nothing is sent. A line that has gone in the meantime (the plan taken off sale, or a
 * newer delete refused) is refused `not_listed`; one sorted already is answered so.
 */
export async function sortSanityDelete(db: Db, refusalId: string, why: string, by: StepBy, closeRow: (listed: { refusalId: string; planId: string; documentId: string | null }) => AuditEntry): Promise<SortedSanityDelete> {
  return db.transaction(async (tx): Promise<SortedSanityDelete> => {
    const [found] = await tx.query<{ plan_id: string }>(REFUSAL_SQL, [refusalId])
    if (!found) return { closed: false, reason: 'not_listed' }
    await tx.query('SELECT id FROM membership_plans WHERE id::text = $1 FOR NO KEY UPDATE', [found.plan_id])
    // Read again in its own statement, after the lock: two presses take turns.
    const [row] = await tx.query<{ plan_id: string; document_id: string | null; sorted: boolean }>(REFUSAL_SQL, [refusalId])
    if (!row) return { closed: false, reason: 'not_listed' }
    if (row.sorted) return { closed: true, alreadyClosed: true }
    if (!(await sanityDeletesListed(tx)).some((line) => line.refusalId === refusalId)) return { closed: false, reason: 'not_listed' }
    await audit.recordAll(tx, [
      {
        actorType: by.actor.type,
        actorId: by.actor.id,
        action: SANITY_DELETE_REFUSED_ACTION,
        entityType: PLAN_ENTITY,
        entityId: row.plan_id,
        requestId: by.requestId,
        details: { state: 'sorted', refusalId, sanityDocumentId: row.document_id, byHand: { why } },
      },
      closeRow({ refusalId, planId: row.plan_id, documentId: row.document_id }),
    ])
    return { closed: true }
  })
}
