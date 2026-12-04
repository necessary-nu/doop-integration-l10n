import { onFrameShown, useFrame, type ElementMarker } from '@doop-design/integration-api'
import { useEffect, useMemo } from 'react'
import { useCanvasState } from '../hooks.ts'
import { useLanguageName, useT } from '../i18n.ts'
import { forget, measure, useOverflow } from '../overflow.ts'
import { showing } from '../status.ts'

/**
 * The markers on a frame's elements while it shows another language: a translation that overflows its box, one
 * written against an older source, and a unit with no translation in the language shown.
 */
export function useMarkers(frameId: string): readonly ElementMarker[] {
  const t = useT()
  const name = useLanguageName()
  const state = useCanvasState()
  const frameState = state?.frames[frameId]
  const languages = state?.languages ?? null
  const frame = useFrame(frameId)
  const size = frame ? `${frame.width}x${frame.height}` : ''
  const shown = useMemo(() => (frameState && languages ? showing(frameState, languages) : []), [frameState, languages])
  const translated = shown
    .filter((unit) => unit.status !== 'missing')
    .map((unit) => unit.elementId)
    .join(' ')

  /* measured now, at the frame's size, and each time its runtime shows a new document: a new version of the frame,
     or the same one composed again with other translations */
  useEffect(() => {
    if (!translated) return forget(frameId)
    const ids = translated.split(' ')
    const remeasure = () => void measure(frameId, ids)
    remeasure()
    return onFrameShown(frameId, remeasure)
  }, [frameId, translated, size])

  const overflow = useOverflow(frameId)
  return useMemo(() => {
    const markers: ElementMarker[] = []
    for (const { elementId, language, status } of shown) {
      const tag = language.toUpperCase()
      const chip = (kind: 'overflow' | 'outdated' | 'missing', label: string, title: string) =>
        markers.push({
          elementId,
          key: kind,
          /* worded in the language this render reads; the hook renders again when it changes */
          title: () => title,
          content: (
            <span className={`l10n-marker l10n-marker--${kind}`} data-l10n-marker={kind}>
              {tag} · {label}
            </span>
          ),
        })
      if (status !== 'missing' && overflow?.[elementId]?.overflows)
        chip('overflow', t('overflows'), t('overflowTitle', { language: name(language) }))
      if (status === 'outdated') chip('outdated', t('outdated'), t('outdatedTitle', { language: name(language) }))
      if (status === 'missing') chip('missing', t('missing'), t('missingTitle', { language: name(language) }))
    }
    return markers
  }, [shown, overflow, t, name])
}
