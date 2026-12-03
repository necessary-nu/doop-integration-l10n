import { useStore, type ElementMarker } from '@doop-design/integration-api'
import { useEffect, useMemo } from 'react'
import { useCanvasState } from '../hooks.ts'
import { useLanguageName, useT } from '../i18n.ts'
import { forget, measure, useOverflow } from '../overflow.ts'
import { showing } from '../status.ts'

/** When to ask a flipped frame's runtime whether its translations fit, after the frame or its translations change:
 *  the composed document reaches the runtime on its own schedule, and web fonts load after it. */
const MEASURE_AFTER_MS = [150, 600, 1500]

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
  const html = useStore((s) => s.canvas?.frames.find((frame) => frame.id === frameId)?.html)
  const size = useStore((s) => {
    const frame = s.canvas?.frames.find((candidate) => candidate.id === frameId)
    return frame ? `${frame.width}x${frame.height}` : ''
  })
  const shown = useMemo(() => (frameState && languages ? showing(frameState, languages) : []), [frameState, languages])
  const translated = shown
    .filter((unit) => unit.status !== 'missing')
    .map((unit) => unit.elementId)
    .join(' ')

  useEffect(() => {
    if (!translated) return forget(frameId)
    const ids = translated.split(' ')
    const timers = MEASURE_AFTER_MS.map((ms) => setTimeout(() => void measure(frameId, ids), ms))
    return () => timers.forEach(clearTimeout)
  }, [frameId, translated, frameState, html, size])

  const overflow = useOverflow(frameId)
  return useMemo(() => {
    const markers: ElementMarker[] = []
    for (const { elementId, language, status } of shown) {
      const tag = language.toUpperCase()
      const chip = (kind: 'overflow' | 'outdated' | 'missing', label: string, title: string) =>
        markers.push({
          elementId,
          key: kind,
          title,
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
