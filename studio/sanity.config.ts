import {defineConfig} from 'sanity'
import {structureTool} from 'sanity/structure'
import {visionTool} from '@sanity/vision'
import {duplicateAtEnd} from './actions/duplicateAtEnd'
import {
  duplicateWithoutPreviousSlugs,
  keepPreviousSlugsOnPublish,
  keepsPreviousSlugs,
} from './actions/keepPreviousSlugs'
import {isOrdered} from './lib/listOrder'
import {schemaTypes} from './schemaTypes'
import {isSingleton, structure} from './structure'

export default defineConfig({
  name: 'default',
  title: 'paddock',

  projectId: 'qx4gqx7t',
  dataset: 'production',

  autoUpdates: false,

  plugins: [structureTool({structure}), visionTool()],

  schema: {
    types: schemaTypes,
  },

  document: {
    // A single document can't be made twice, deleted or unpublished.
    newDocumentOptions: (items) => items.filter((item) => !isSingleton(item.templateId)),
    actions: (actions, {schemaType}) => {
      if (isSingleton(schemaType)) {
        return actions.filter(
          ({action}) => action === 'publish' || action === 'discardChanges' || action === 'restore',
        )
      }
      // A document with an address keeps its old slugs on publish, and a copy of it starts with none (W72a).
      const slugged = keepsPreviousSlugs(schemaType)
        ? actions.map((action) => {
            if (action.action === 'publish') return keepPreviousSlugsOnPublish(action)
            if (action.action === 'duplicate') return duplicateWithoutPreviousSlugs(action)
            return action
          })
        : actions
      // A copy of an add-on or a product goes to the end of its draggable list (W124).
      if (!isOrdered(schemaType)) return slugged
      return slugged.map((action) => (action.action === 'duplicate' ? duplicateAtEnd(action) : action))
    },
  },
})
