import {
  Button,
  IconButton,
  Input,
  PanelBody,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  pageFrames,
  showToast,
  useStore,
  type IntegrationLayersTab,
} from '@doop-design/integration-api'
import { useRef, useState, type FormEvent } from 'react'
import type { ExchangeFormat } from '../../shared/exchange.ts'
import { LANGUAGE_TAG, type FrameState, type Languages } from '../../shared/model.ts'
import { downloadStrings, importStrings, reasonOf } from '../api.ts'
import { changeLanguages } from '../edits.ts'
import { useCanEdit, useCanvasState, usePageId } from '../hooks.ts'
import { tr, useLanguageName, useT } from '../i18n.ts'
import { plainText, statusOf } from '../status.ts'
import { TranslationField } from './fields.tsx'
import { CloseGlyph, LanguagesGlyph } from './glyphs.tsx'

/** The canvas's languages, and the strings of the page in view in one of them, in the Layers panel. */
function StringsPanel({ canvasId }: { canvasId: string }) {
  const state = useCanvasState()
  const languages = state?.languages ?? null
  const canEdit = useCanEdit()
  const [focus, setFocus] = useState<string | null>(null)
  const into = focus && languages?.targets.includes(focus) ? focus : (languages?.targets[0] ?? null)
  return (
    <div className="l10n-tab" data-l10n-tab="">
      <PanelBody>
        <LanguagesEditor languages={languages} canEdit={canEdit} />
        {languages && into && (
          <Units languages={languages} into={into} onInto={setFocus} frames={state?.frames ?? {}} canEdit={canEdit} />
        )}
      </PanelBody>
      {languages && <Exchange canvasId={canvasId} into={into} canEdit={canEdit} />}
    </div>
  )
}

function LanguagesEditor({ languages, canEdit }: { languages: Languages | null; canEdit: boolean }) {
  const t = useT()
  const name = useLanguageName()
  const [source, setSource] = useState('en')
  const [adding, setAdding] = useState('')
  const tag = adding.trim()

  function add(event: FormEvent) {
    event.preventDefault()
    if (!LANGUAGE_TAG.test(tag)) return
    const from = languages?.source ?? source.trim()
    if (tag === from) return showToast(tr('sourceIsTarget', { language: name(tag) }))
    void changeLanguages({ source: from, targets: [...(languages?.targets ?? []), tag] }).then(
      (landed) => landed && setAdding(''),
    )
  }

  return (
    <section className="l10n-block" data-l10n-languages="">
      {!languages && <p className="l10n-note">{t('noLanguages')}</p>}
      <div className="l10n-line">
        <span className="l10n-label">{t('sourceLanguage')}</span>
        {languages ? (
          <Select
            value={languages.source}
            disabled={!canEdit}
            onValueChange={(next) =>
              void changeLanguages({
                source: next,
                targets: [languages.source, ...languages.targets].filter((language) => language !== next),
              })
            }
          >
            <SelectTrigger size="sm" className="l10n-select" data-l10n-source="" aria-label={t('sourceLanguage')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[languages.source, ...languages.targets].map((language) => (
                <SelectItem key={language} value={language}>
                  {name(language)} · {language}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Input
            inputSize="sm"
            className="l10n-input"
            data-l10n-source=""
            aria-label={t('sourceLanguage')}
            value={source}
            disabled={!canEdit}
            onChange={(event) => setSource(event.target.value)}
          />
        )}
      </div>
      <div className="l10n-line l10n-line--top">
        <span className="l10n-label">{t('targets')}</span>
        <div className="l10n-chips">
          {languages?.targets.map((language) => (
            <span key={language} className="l10n-chip" data-l10n-target={language} title={name(language)}>
              {language}
              {canEdit && (
                <IconButton
                  size="sm"
                  className="l10n-chip-remove"
                  aria-label={t('removeLanguage', { language: name(language) })}
                  onClick={() =>
                    void changeLanguages({
                      source: languages.source,
                      targets: languages.targets.filter((other) => other !== language),
                    })
                  }
                >
                  <CloseGlyph size={10} />
                </IconButton>
              )}
            </span>
          ))}
        </div>
      </div>
      {canEdit && (
        <form className="l10n-line" onSubmit={add}>
          <Input
            inputSize="sm"
            className="l10n-input"
            data-l10n-add-language=""
            placeholder={t('languageTag')}
            aria-label={t('languageTag')}
            value={adding}
            onChange={(event) => setAdding(event.target.value)}
          />
          <Button size="sm" type="submit" disabled={!LANGUAGE_TAG.test(tag)}>
            {t('addLanguage')}
          </Button>
        </form>
      )}
    </section>
  )
}

/** The units of the page in view, each with its text in the language picked and a dot per target language. */
function Units({
  languages,
  into,
  onInto,
  frames,
  canEdit,
}: {
  languages: Languages
  into: string
  onInto: (language: string) => void
  frames: Record<string, FrameState>
  canEdit: boolean
}) {
  const t = useT()
  const name = useLanguageName()
  const canvas = useStore((s) => s.canvas)
  const pageId = usePageId()
  const onPage = canvas && pageId ? pageFrames(canvas, pageId) : []
  const groups = onPage.flatMap((frame) => {
    const state = frames[frame.id]
    const units = state ? Object.entries(state.units).filter(([, unit]) => !unit.missing) : []
    return state && units.length ? [{ frame, state, units }] : []
  })
  return (
    <section className="l10n-block" data-l10n-units="">
      <div className="l10n-line">
        <span className="l10n-label">{t('translatingInto')}</span>
        <Select value={into} onValueChange={onInto}>
          <SelectTrigger size="sm" className="l10n-select" data-l10n-into="" aria-label={t('translatingInto')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {languages.targets.map((language) => (
              <SelectItem key={language} value={language}>
                {name(language)} · {language}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {!groups.length && <p className="l10n-note">{t('noUnits')}</p>}
      {groups.map(({ frame, state, units }) => (
        <div key={frame.id} className="l10n-group" data-l10n-frame={frame.id}>
          <h4 className="l10n-group-title">{frame.name}</h4>
          {units.map(([elementId, unit]) => (
            <div key={elementId} className="l10n-unit" data-l10n-cell={elementId}>
              <div className="l10n-unit-head">
                <span className="l10n-source" title={plainText(unit.sourceHtml)}>
                  {plainText(unit.sourceHtml)}
                </span>
                <span className="l10n-dots">
                  {languages.targets.map((language) => {
                    const status = statusOf(state, elementId, language)
                    return (
                      <span
                        key={language}
                        className={`l10n-dot l10n-dot--${status}`}
                        data-l10n-dot={`${language}:${status}`}
                        title={`${name(language)}: ${t(status)}`}
                      />
                    )
                  })}
                </span>
              </div>
              {canEdit ? (
                <TranslationField
                  frameId={frame.id}
                  elementId={elementId}
                  language={into}
                  frameState={state}
                  tagged={false}
                />
              ) : (
                <span className="l10n-source">{plainText(state.strings[elementId]?.[into]?.html ?? '')}</span>
              )}
            </div>
          ))}
        </div>
      ))}
    </section>
  )
}

function Exchange({ canvasId, into, canEdit }: { canvasId: string; into: string | null; canEdit: boolean }) {
  const t = useT()
  const picker = useRef<HTMLInputElement>(null)

  function download(format: ExchangeFormat, languages?: string[]) {
    downloadStrings(canvasId, format, languages).catch((error: unknown) =>
      showToast(tr('failed', { reason: reasonOf(error) })),
    )
  }

  async function upload(file: File) {
    const format: ExchangeFormat = /\.json$/i.test(file.name) ? 'json' : 'xliff'
    try {
      const { imported, refused } = await importStrings(canvasId, format, await file.text())
      showToast(
        refused.length
          ? tr('importedRefused', { count: imported, refused: refused.length, reason: refused[0]!.reason })
          : tr('imported', { count: imported }),
      )
    } catch (error) {
      showToast(tr('failed', { reason: reasonOf(error) }))
    }
  }

  return (
    <footer className="l10n-tab-footer">
      <Button size="sm" data-l10n-export="json" onClick={() => download('json')}>
        {t('exportJson')}
      </Button>
      {into && (
        <Button size="sm" data-l10n-export="xliff" onClick={() => download('xliff', [into])}>
          {t('exportXliff')}
        </Button>
      )}
      {canEdit && (
        <>
          <Button size="sm" data-l10n-import="" onClick={() => picker.current?.click()}>
            {t('import')}
          </Button>
          <input
            ref={picker}
            type="file"
            accept=".json,.xlf,.xliff,.xml,application/json,application/x-xliff+xml"
            hidden
            data-l10n-import-file=""
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void upload(file)
            }}
          />
        </>
      )}
    </footer>
  )
}

export const stringsTab: IntegrationLayersTab = {
  id: 'strings',
  /* read as the panel renders, so the tab follows a change of interface language */
  get label() {
    return tr('stringsTab')
  },
  icon: <LanguagesGlyph />,
  Panel: StringsPanel,
}
