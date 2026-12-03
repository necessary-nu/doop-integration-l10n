import type { LayerBadgeProps } from '@doop-design/integration-api'
import { elementIdAt } from '../elements.ts'
import { useCanvasState } from '../hooks.ts'
import { useT } from '../i18n.ts'
import { pending } from '../status.ts'

/** A dot at the end of a Layers row whose unit (or, on a frame's row, any of whose units) has a translation into
 *  one of the canvas's languages missing or out of date. Outdated ones read stronger: they are wrong, not absent. */
export function LayerBadge({ frame, selector }: LayerBadgeProps) {
  const t = useT()
  const state = useCanvasState()
  const frameState = state?.frames[frame.id]
  const languages = state?.languages
  if (!frameState || !languages?.targets.length || !Object.keys(frameState.units).length) return null
  const elementId = selector === null ? undefined : elementIdAt(frame.id, frame.html, selector)
  if (elementId === null || (elementId !== undefined && !frameState.units[elementId])) return null
  const { missing, outdated } = pending(frameState, languages, elementId)
  if (!missing && !outdated) return null
  const title = [missing ? `${t('missing')}: ${missing}` : null, outdated ? `${t('outdated')}: ${outdated}` : null]
    .filter(Boolean)
    .join(' · ')
  return (
    <span
      className={`l10n-badge l10n-badge--${outdated ? 'outdated' : 'missing'}`}
      data-l10n-badge={outdated ? 'outdated' : 'missing'}
      title={title}
      aria-label={title}
    />
  )
}
