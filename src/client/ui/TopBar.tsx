import {
  DropdownMenu,
  DropdownMenuCaption,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useCanEdit,
  useCurrentPageId,
  type TopBarProps,
} from '@doop-design/integration-api'
import { flip } from '../edits.ts'
import { openStrings, useCanvasState, usePageLanguage } from '../hooks.ts'
import { useLanguageName, useT } from '../i18n.ts'
import { ChevronGlyph, LanguagesGlyph } from './glyphs.tsx'

/** The language the page in view shows, in the canvas bar: a pick of the source or any target flips the page. */
export function TopBar(_props: TopBarProps) {
  const t = useT()
  const name = useLanguageName()
  const languages = useCanvasState()?.languages ?? null
  const canEdit = useCanEdit()
  const pageId = useCurrentPageId()
  const shown = usePageLanguage(pageId)
  const current = shown === 'mixed' ? 'mixed' : (shown ?? languages?.source ?? null)
  const label = !languages ? t('translate') : current === 'mixed' ? t('mixed') : current!.toUpperCase()

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="l10n-bar"
          data-l10n-switch=""
          data-l10n-shown={current ?? ''}
          aria-label={t('languageOfPage')}
          title={current && current !== 'mixed' ? name(current) : t('languageOfPage')}
        >
          <LanguagesGlyph />
          <span>{label}</span>
          <ChevronGlyph size={12} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent width="md" align="end">
        {languages ? (
          <>
            <DropdownMenuCaption>{canEdit ? t('languageOfPage') : t('readOnly')}</DropdownMenuCaption>
            <DropdownMenuRadioGroup
              value={current ?? ''}
              onValueChange={(language) => {
                if (pageId) void flip({ pageId }, language === languages.source ? null : language)
              }}
            >
              {[languages.source, ...languages.targets].map((language) => (
                <DropdownMenuRadioItem
                  key={language}
                  value={language}
                  disabled={!canEdit}
                  data-l10n-language={language}
                  description={language}
                >
                  {language === languages.source ? t('sourceSuffix', { language: name(language) }) : name(language)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={openStrings}>{t('openStrings')}</DropdownMenuItem>
          </>
        ) : (
          <DropdownMenuItem onSelect={openStrings}>{t('setUpLanguages')}</DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
