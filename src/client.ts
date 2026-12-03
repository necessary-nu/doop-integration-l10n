import type { ClientIntegration } from '@doop-design/integration-api'
import { createRoomStore } from './client/store.ts'
import { apply, strip } from './shared/compose.ts'
import type { ComposeData } from './shared/model.ts'

/**
 * The localisation integration's browser side (client.js), for now the room data and the compose transform, so the
 * editor shows a flipped frame the way server renders do. The editor's controls come in the client stage (DESIGN.md,
 * "What the client does"); until then a person's edit of a translation in place is not recorded (`strip` puts the
 * source back), so translations are written through the routes and MCP only.
 */
export const roomStore = createRoomStore()

const integration: ClientIntegration = {
  id: 'l10n',
  name: 'Localisation',
  onRoomData: roomStore.onRoomData,
  onRoomMessage: roomStore.onRoomMessage,
  compose: {
    frameData: roomStore.frameData,
    subscribe: roomStore.subscribe,
    apply: (html, data) => apply(html, data as ComposeData),
    strip,
  },
}

export default integration
