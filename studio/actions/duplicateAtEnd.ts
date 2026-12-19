import {useRef} from 'react'
import {useClient, type DuplicateDocumentActionComponent} from 'sanity'
import {LAST_RANK_QUERY, rankAfter} from '../lib/listOrder'

/**
 * W124 (WQ430): the Duplicate action of a type with a draggable list. A copy would hold its original's place, and the list
 * can't put anything between two documents in one place: so it is given the place after the last one, as a new one is.
 * When that can't be read it has none, and comes last all the same.
 */
export function duplicateAtEnd(
  duplicateAction: DuplicateDocumentActionComponent,
): DuplicateDocumentActionComponent {
  const DuplicateAtEnd: DuplicateDocumentActionComponent = (props) => {
    const client = useClient({apiVersion: '2025-02-19'})
    const rank = useRef<string | null>(null)
    const original = duplicateAction({
      ...props,
      mapDocument: (document) => {
        const {orderRank: _originals, ...copy} = props.mapDocument?.(document) ?? document
        return rank.current ? {...copy, orderRank: rank.current} : copy
      },
    })
    if (!original) return null
    return {
      ...original,
      onHandle: async () => {
        rank.current = await client
          .fetch<string | null>(LAST_RANK_QUERY, {type: props.type}, {perspective: 'raw'})
          .then(rankAfter, () => null)
        original.onHandle?.()
      },
    }
  }
  DuplicateAtEnd.action = 'duplicate'
  DuplicateAtEnd.displayName = 'DuplicateAtEnd'
  return DuplicateAtEnd
}
