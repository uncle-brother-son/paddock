import type { InitialValueResolverContext } from 'sanity'
import { LAST_RANK_QUERY, rankAfter } from '../../lib/listOrder'

/**
 * W124 (WQ430): what the hidden `orderRank` field of a type with a draggable list is (structure.ts): a document's place in
 * it, written when it is dragged. A new document starts after the last one, so it lands at the end of the list. Each type
 * spells out the field's name and type itself, where web/scripts/check-fast-level.mjs looks for what the webhook reads.
 */
export const hiddenPlace = (type: string) => ({
  title: 'Order',
  hidden: true,
  readOnly: true,
  initialValue: async (_: unknown, { getClient }: InitialValueResolverContext) =>
    rankAfter(await getClient({ apiVersion: '2025-02-19' }).fetch<string | null>(LAST_RANK_QUERY, { type }, { perspective: 'raw' })),
})
