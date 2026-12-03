import { Textarea } from '@doop-design/integration-api'
import { useState, type KeyboardEvent } from 'react'
import type { FrameState } from '../../shared/model.ts'
import { translate } from '../edits.ts'
import { useLanguageName, useT } from '../i18n.ts'
import { useOverflow } from '../overflow.ts'
import { statusOf, type StringStatus } from '../status.ts'

/** One unit's text in one language, edited in place: saved on blur or ⌘↩ (an empty field deletes it), Esc puts
 *  the stored text back. Its state (missing, outdated, overflowing while the frame shows it) under it. */
export function TranslationField({
  frameId,
  elementId,
  language,
  frameState,
  tagged = true,
}: {
  frameId: string
  elementId: string
  language: string
  frameState: FrameState
  /** the language's tag beside the field, as the element section lists every language */
  tagged?: boolean
}) {
  const t = useT()
  const name = useLanguageName()
  const stored = frameState.strings[elementId]?.[language]?.html ?? ''
  const status = statusOf(frameState, elementId, language)
  const shownHere = (frameState.layers[elementId] ?? frameState.shown) === language
  const overflow = useOverflow(frameId)?.[elementId]
  /* the stored text until the field is edited; a change to the stored text from elsewhere replaces the draft */
  const [draft, setDraft] = useState<{ base: string; text: string } | null>(null)
  const text = draft && draft.base === stored ? draft.text : stored

  function commit() {
    if (text === stored) return setDraft(null)
    void translate(frameId, elementId, language, text.trim()).then(() => setDraft(null))
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      commit()
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      setDraft(null)
    }
  }

  const field = (
    <div className="l10n-field-wrap">
      <Textarea
        variant="well"
        rows={2}
        className="l10n-field"
        data-l10n-field={language}
        data-l10n-unit={elementId}
        aria-label={name(language)}
        placeholder={t('placeholder')}
        value={text}
        onChange={(event) => setDraft({ base: stored, text: event.target.value })}
        onBlur={commit}
        onKeyDown={onKeyDown}
      />
      <StatusLine
        status={status}
        overflows={shownHere && status !== 'missing' && !!overflow?.overflows}
        language={name(language)}
      />
    </div>
  )
  if (!tagged) return field
  return (
    <div className="l10n-row l10n-row--field">
      <span className="l10n-tag" title={name(language)}>
        {language}
      </span>
      {field}
    </div>
  )
}

export function StatusLine({
  status,
  overflows,
  language,
}: {
  status: StringStatus
  overflows: boolean
  language: string
}) {
  const t = useT()
  if (status === 'done' && !overflows) return null
  return (
    <span className="l10n-states">
      {status === 'missing' && (
        <span
          className="l10n-state l10n-state--missing"
          data-l10n-state="missing"
          title={t('missingTitle', { language })}
        >
          {t('missing')}
        </span>
      )}
      {status === 'outdated' && (
        <span
          className="l10n-state l10n-state--outdated"
          data-l10n-state="outdated"
          title={t('outdatedTitle', { language })}
        >
          {t('outdated')}
        </span>
      )}
      {overflows && (
        <span
          className="l10n-state l10n-state--overflow"
          data-l10n-state="overflow"
          title={t('overflowTitle', { language })}
        >
          {t('overflows')}
        </span>
      )}
    </span>
  )
}
