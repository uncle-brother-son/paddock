// Brief W124 (WQ430): gives the two draggable lists their first order, which is today's, and takes Shop Settings' old
// Featured Order away. Run by the lead, with Wayne's yes. Each prints its plan and changes nothing without --write.
//
// From studio/, in this order (briefs/W124-report.md says what comes between them):
//   npx sanity exec scripts/w124-list-order.ts --with-user-token -- products --write               before the Worker is pushed
//   npx sanity exec scripts/w124-list-order.ts --with-user-token -- add-ons --write                once the Worker is live
//   npx sanity exec scripts/w124-list-order.ts --with-user-token -- clear-featured-order --write   once the Studio is deployed
//
// What it gives is worked out in lib/listOrder.ts (tested in web/lib/sanity/list-order.test.ts). A document that has a
// place keeps it: run again, `products` and `add-ons` only put one made meanwhile at the end.
import {getCliClient} from 'sanity/cli'
import {planList, type ListedDocument} from '../lib/listOrder'

// The two things of Node's `process` this script uses (the Studio has no Node type package).
declare const process: {argv: string[]; exitCode?: number}

const write = process.argv.includes('--write')
const STEPS = ['products', 'add-ons', 'clear-featured-order'] as const
const step = STEPS.find((one) => process.argv.includes(one))

// Every version of every document: a draft has its published document's place.
const client = getCliClient({apiVersion: '2025-02-19'}).withConfig({perspective: 'raw', useCdn: false})

const READ = `{
  "documents": *[_type in ["addon", "product"]]{_id, _type, _createdAt, name, "category": select(_type == "addon" => category), orderRank},
  "settings": *[_id in ["shopSettings", "drafts.shopSettings"] && defined(featuredOrder)]{_id, "featured": featuredOrder[]._ref}
}`
type Read = {documents: ListedDocument[]; settings: Array<{_id: string; featured: string[] | null}>}

async function run(): Promise<void> {
  if (!step) throw new Error(`Say which: ${STEPS.join(', ')}`)
  const {projectId, dataset} = client.config()
  const {documents, settings} = await client.fetch<Read>(READ)
  // What the site shows is the published settings' order.
  const featured = settings.find(({_id}) => _id === 'shopSettings')?.featured ?? []
  const plan = planList(documents, step === 'add-ons' ? 'addon' : 'product', featured)
  const transaction = client.transaction()
  let changes = 0
  console.log(`W124 ${step} on ${projectId}/${dataset}`)

  if (step === 'clear-featured-order') {
    if (plan.patches.length > 0) throw new Error('Some products have no place yet: run "products --write" first.')
    for (const {_id, featured: ids} of settings) {
      console.log(`  ${_id}: Featured Order taken away (${(ids ?? []).join(', ') || 'empty'})`)
      transaction.patch(_id, (patch) => patch.unset(['featuredOrder']))
      changes += 1
    }
  } else {
    for (const [index, {id, name, orderRank, isNew}] of plan.order.entries()) {
      console.log(`  ${index + 1}. ${name} (${id}) ${orderRank}${isNew ? '' : ' (as it is)'}`)
    }
    for (const {id, orderRank} of plan.patches) {
      transaction.patch(id, (patch) => patch.setIfMissing({orderRank}))
      changes += 1
    }
  }

  if (changes === 0) console.log('\nNothing to change.')
  else if (!write) console.log(`\nDRY RUN: nothing was changed. --write changes ${changes} document(s).`)
  else {
    const result = await transaction.commit()
    console.log(`\nWRITTEN in one transaction (${result.transactionId}): ${result.documentIds.join(', ')}`)
  }
}

run().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
