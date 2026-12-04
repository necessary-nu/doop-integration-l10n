import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  useCanEdit,
  type ElementMenuProps,
  type FrameMenuProps,
  type PageMenuProps,
} from '@doop-design/integration-api'
import type { ReactNode } from 'react'
import type { Languages } from '../../shared/model.ts'
import { flip, makeAllTranslatable, makeTranslatable, stopTranslating } from '../edits.ts'
import { useCanvasState, usePageLanguage } from '../hooks.ts'
import { useLanguageName, useT } from '../i18n.ts'
import { CheckGlyph } from './glyphs.tsx'

/** A submenu of the canvas's languages; `current` wears the check. `inherit` adds a first row for null. */
function LanguagesSub({
  label,
  languages,
  current,
  inherit,
  onPick,
}: {
  label: string
  languages: Languages
  current: string | null | undefined
  inherit?: string
  onPick: (language: string | null) => void
}) {
  const t = useT()
  const name = useLanguageName()
  const row = (key: string, value: string | null, text: ReactNode) => (
    <ContextMenuItem key={key} data-l10n-show={key} onSelect={() => onPick(value)}>
      <span className="l10n-menu-check">{current === value ? <CheckGlyph /> : null}</span>
      {text}
    </ContextMenuItem>
  )
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger data-l10n-show-in="">{label}</ContextMenuSubTrigger>
      <ContextMenuSubContent>
        {inherit !== undefined && row('inherit', null, inherit)}
        {row(
          languages.source,
          inherit === undefined ? null : languages.source,
          t('sourceSuffix', { language: name(languages.source) }),
        )}
        {languages.targets.map((language) => row(language, language, name(language)))}
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}

export function PageMenu({ page }: PageMenuProps) {
  const t = useT()
  const languages = useCanvasState()?.languages
  const canEdit = useCanEdit()
  const shown = usePageLanguage(page.id)
  if (!languages?.targets.length || !canEdit) return null
  return (
    <LanguagesSub
      label={t('showIn')}
      languages={languages}
      current={shown === 'mixed' ? undefined : shown}
      onPick={(language) => void flip({ pageId: page.id }, language === languages.source ? null : language)}
    />
  )
}

export function FrameMenu({ frames }: FrameMenuProps) {
  const t = useT()
  const state = useCanvasState()
  const canEdit = useCanEdit()
  if (!canEdit) return null
  const languages = state?.languages
  const shown = new Set(frames.map((frame) => state?.frames[frame.id]?.shown ?? null))
  const [only] = shown
  return (
    <>
      {languages?.targets.length ? (
        <LanguagesSub
          label={t('showIn')}
          languages={languages}
          current={shown.size === 1 ? only : undefined}
          onPick={(language) => {
            const picked = language === languages.source ? null : language
            void (async () => {
              for (const frame of frames) await flip({ frameId: frame.id }, picked)
            })()
          }}
        />
      ) : null}
      <ContextMenuItem data-l10n-make-all="" onSelect={() => void makeAllTranslatable(frames.map((frame) => frame.id))}>
        {t('makeAllTranslatable')}
      </ContextMenuItem>
    </>
  )
}

export function ElementMenu({ frame, selector, elementId }: ElementMenuProps) {
  const t = useT()
  const state = useCanvasState()
  const canEdit = useCanEdit()
  if (!canEdit || (!selector && !elementId)) return null
  const frameState = state?.frames[frame.id]
  const unit = elementId ? frameState?.units[elementId] : undefined
  const languages = state?.languages
  if (!unit || !elementId)
    return (
      <ContextMenuItem
        data-l10n-make=""
        onSelect={() => void makeTranslatable(frame.id, elementId ? { elementId } : { selector: selector! })}
      >
        {t('makeTranslatable')}
      </ContextMenuItem>
    )
  return (
    <>
      {languages?.targets.length ? (
        <LanguagesSub
          label={t('showLayerIn')}
          languages={languages}
          current={frameState?.layers[elementId] ?? null}
          inherit={t('asFrame')}
          onPick={(language) => void flip({ frameId: frame.id, elementId }, language)}
        />
      ) : null}
      <ContextMenuItem data-l10n-stop="" onSelect={() => void stopTranslating(frame.id, elementId)}>
        {t('stopTranslating')}
      </ContextMenuItem>
    </>
  )
}
