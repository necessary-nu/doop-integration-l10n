import { Button, IconButton, PropertySection, type ElementSectionProps } from '@doop-design/integration-api'
import { makeTranslatable, stopTranslating } from '../edits.ts'
import { elementIdAt } from '../elements.ts'
import { useCanEdit, useCanvasState } from '../hooks.ts'
import { useT } from '../i18n.ts'
import { plainText } from '../status.ts'
import { TranslationField } from './fields.tsx'
import { CloseGlyph } from './glyphs.tsx'

/** The picked layer's translations, in the element panel: its source, and each target language's text to edit, with
 *  how it stands. A layer that is not translatable yet offers to become one. */
export function ElementSection({ frame, selector }: ElementSectionProps) {
  const t = useT()
  const state = useCanvasState()
  const canEdit = useCanEdit()
  const elementId = elementIdAt(frame.id, frame.html, selector)
  const frameState = state?.frames[frame.id]
  const unit = elementId ? frameState?.units[elementId] : undefined
  const languages = state?.languages
  if (!canEdit) return null
  if (!unit || !elementId || !frameState)
    return languages ? (
      <PropertySection title={t('translations')}>
        <Button
          size="sm"
          data-l10n-make=""
          onClick={() => void makeTranslatable(frame.id, elementId ? { elementId } : { selector })}
        >
          {t('makeTranslatable')}
        </Button>
      </PropertySection>
    ) : null
  return (
    <PropertySection
      title={t('translations')}
      action={
        <IconButton
          size="sm"
          aria-label={t('stopTranslating')}
          onClick={() => void stopTranslating(frame.id, elementId)}
        >
          <CloseGlyph size={12} />
        </IconButton>
      }
    >
      <div className="l10n-section" data-l10n-section={elementId}>
        {unit.missing && <p className="l10n-note">{t('elementMissing')}</p>}
        {languages && (
          <div className="l10n-row">
            <span className="l10n-tag" title={languages.source}>
              {languages.source}
            </span>
            <span className="l10n-source" title={plainText(unit.sourceHtml)}>
              {plainText(unit.sourceHtml)}
            </span>
          </div>
        )}
        {languages?.targets.map((language) => (
          <TranslationField
            key={language}
            frameId={frame.id}
            elementId={elementId}
            language={language}
            frameState={frameState}
          />
        ))}
      </div>
    </PropertySection>
  )
}
