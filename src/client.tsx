import type { ClientIntegration } from '@doop-design/integration-api'
import { roomStore } from './client/store.ts'
import { captureEdits, showNextLanguage } from './client/edits.ts'
import { tr } from './client/i18n.ts'
import { ElementSection } from './client/ui/ElementSection.tsx'
import { LayerBadge } from './client/ui/LayerBadge.tsx'
import { useMarkers } from './client/ui/markers.tsx'
import { ElementMenu, FrameMenu, PageMenu } from './client/ui/menus.tsx'
import { stringsTab } from './client/ui/StringsTab.tsx'
import { TopBar } from './client/ui/TopBar.tsx'
import { apply, strip } from './shared/compose.ts'
import type { ComposeData } from './shared/model.ts'

/**
 * The localisation integration's browser side (client.js): the room data, the compose transform (so the editor shows
 * a flipped frame the way server renders do), the capture of a person's edit of a translation in the frame, and the
 * editor's controls. See DESIGN.md, "What the client does".
 */
export { roomStore }

const integration: ClientIntegration = {
  id: 'l10n',
  name: () => tr('name'),
  onRoomData: roomStore.onRoomData,
  onRoomMessage: roomStore.onRoomMessage,
  compose: {
    frameData: roomStore.frameData,
    subscribe: roomStore.subscribe,
    apply: (html, data) => apply(html, data as ComposeData),
    strip(html, frameId) {
      captureEdits(frameId, html)
      return strip(html)
    },
  },
  topBar: TopBar,
  pageMenu: PageMenu,
  frameMenu: FrameMenu,
  elementMenu: ElementMenu,
  elementSection: ElementSection,
  layersTab: stringsTab,
  layerBadge: LayerBadge,
  useMarkers,
  actions: [
    {
      id: 'next-language',
      label: () => tr('nextLanguage'),
      menu: 'view',
      section: 90,
      edit: true,
      enabled: () => !!roomStore.getState()?.languages?.targets.length,
      run: showNextLanguage,
    },
  ],
}

export default integration
