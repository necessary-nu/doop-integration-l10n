import { getLanguage, useLanguage } from '@doop-design/integration-api'
import { useMemo } from 'react'

/**
 * The package's own words, in the language Doop's interface is in (`useLanguage`): English and Brazilian Portuguese,
 * the two Doop ships. `{name}` placeholders are filled from `vars`. Language names come from the browser
 * (`Intl.DisplayNames`) in the interface's language.
 */

const en = {
  name: 'Localisation',
  stringsTab: 'Strings',
  showIn: 'Show in',
  showLayerIn: 'Show this layer in',
  asFrame: 'As the frame',
  source: 'Source',
  sourceSuffix: '{language} (source)',
  mixed: 'Mixed',
  translate: 'Translate',
  languageOfPage: 'Language of this page',
  setUpLanguages: 'Set up languages…',
  openStrings: 'Open Strings',
  makeTranslatable: 'Make translatable',
  makeAllTranslatable: 'Make all text translatable',
  stopTranslating: 'Stop translating',
  translations: 'Translations',
  noLanguages: 'Name the source language and the languages to translate into.',
  sourceLanguage: 'Source language',
  targets: 'Translated into',
  addLanguage: 'Add',
  languageTag: 'Language tag (de, pt-BR)',
  removeLanguage: 'Remove {language}',
  translatingInto: 'Translating into',
  noUnits: 'No text on this page is translatable yet. Right-click a frame and choose “Make all text translatable”.',
  done: 'Translated',
  missing: 'Missing',
  outdated: 'Outdated',
  overflows: 'Overflows',
  missingTitle: 'No {language} translation yet',
  outdatedTitle: 'The source changed since this {language} translation was written',
  overflowTitle: 'The {language} text does not fit its box',
  elementMissing: 'The frame no longer has this element',
  exportJson: 'Export JSON',
  exportXliff: 'Export XLIFF',
  import: 'Import…',
  imported: 'Imported {count} translations',
  importedRefused: 'Imported {count} translations; {refused} refused: {reason}',
  madeTranslatable: 'Made {count} texts translatable',
  madeNone: 'No text to make translatable',
  madeOne: 'Made translatable',
  setLanguagesFirst: 'Made translatable. Name the languages in the Strings tab.',
  editLabel: 'Edit the {language} text',
  setStringLabel: 'Translate into {language}',
  flipLabel: 'Show {language}',
  languagesLabel: 'Change languages',
  unitLabel: 'Make translatable',
  stopLabel: 'Stop translating',
  failed: 'Localisation: {reason}',
  notSaved: 'The {language} text was not saved: {reason}',
  nextLanguage: 'Show page in next language',
  readOnly: 'Only editors can change what the canvas shows',
  placeholder: 'Translation',
  sourceIsTarget: '{language} is already the source',
} as const

export type MessageKey = keyof typeof en
type Catalog = Record<MessageKey, string>

const ptBR: Catalog = {
  name: 'Localização',
  stringsTab: 'Textos',
  showIn: 'Mostrar em',
  showLayerIn: 'Mostrar esta camada em',
  asFrame: 'Como o quadro',
  source: 'Original',
  sourceSuffix: '{language} (original)',
  mixed: 'Misto',
  translate: 'Traduzir',
  languageOfPage: 'Idioma desta página',
  setUpLanguages: 'Configurar idiomas…',
  openStrings: 'Abrir Textos',
  makeTranslatable: 'Tornar traduzível',
  makeAllTranslatable: 'Tornar todo o texto traduzível',
  stopTranslating: 'Parar de traduzir',
  translations: 'Traduções',
  noLanguages: 'Indique o idioma original e os idiomas para os quais traduzir.',
  sourceLanguage: 'Idioma original',
  targets: 'Traduzido para',
  addLanguage: 'Adicionar',
  languageTag: 'Código do idioma (de, pt-BR)',
  removeLanguage: 'Remover {language}',
  translatingInto: 'Traduzindo para',
  noUnits:
    'Nenhum texto desta página é traduzível ainda. Clique com o botão direito num quadro e escolha “Tornar todo o texto traduzível”.',
  done: 'Traduzida',
  missing: 'Falta',
  outdated: 'Desatualizada',
  overflows: 'Transborda',
  missingTitle: 'Ainda sem tradução em {language}',
  outdatedTitle: 'O original mudou desde que esta tradução em {language} foi escrita',
  overflowTitle: 'O texto em {language} não cabe na caixa',
  elementMissing: 'O quadro não tem mais este elemento',
  exportJson: 'Exportar JSON',
  exportXliff: 'Exportar XLIFF',
  import: 'Importar…',
  imported: '{count} traduções importadas',
  importedRefused: '{count} traduções importadas; {refused} recusadas: {reason}',
  madeTranslatable: '{count} textos tornados traduzíveis',
  madeNone: 'Nenhum texto para tornar traduzível',
  madeOne: 'Tornado traduzível',
  setLanguagesFirst: 'Tornado traduzível. Indique os idiomas na aba Textos.',
  editLabel: 'Editar o texto em {language}',
  setStringLabel: 'Traduzir para {language}',
  flipLabel: 'Mostrar {language}',
  languagesLabel: 'Alterar idiomas',
  unitLabel: 'Tornar traduzível',
  stopLabel: 'Parar de traduzir',
  failed: 'Localização: {reason}',
  notSaved: 'O texto em {language} não foi salvo: {reason}',
  nextLanguage: 'Mostrar a página no próximo idioma',
  readOnly: 'Só editores podem mudar o que o canvas mostra',
  placeholder: 'Tradução',
  sourceIsTarget: '{language} já é o idioma original',
}

const CATALOGS: Record<string, Catalog> = { en, 'pt-BR': ptBR }

export type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string

export function translator(locale: string): Translate {
  const catalog = CATALOGS[locale] ?? en
  return (key, vars) => {
    const text: string = catalog[key] ?? en[key]
    return vars ? text.replace(/\{(\w+)\}/g, (whole, name: string) => String(vars[name] ?? whole)) : text
  }
}

/** The package's words in the interface's language as it is when called: for code outside React (toasts, undo labels). */
export function tr(key: MessageKey, vars?: Record<string, string | number>): string {
  return translator(getLanguage())(key, vars)
}

export function useT(): Translate {
  const locale = useLanguage()
  return useMemo(() => translator(locale), [locale])
}

const names = new Map<string, Intl.DisplayNames | null>()

/** A language's name in the interface's language ("German", "Alemão"), its tag when the browser has none. */
export function languageName(tag: string, locale: string = getLanguage()): string {
  let display = names.get(locale)
  if (display === undefined) {
    try {
      display = new Intl.DisplayNames([locale], { type: 'language' })
    } catch {
      display = null
    }
    names.set(locale, display)
  }
  try {
    return display?.of(tag) ?? tag
  } catch {
    return tag
  }
}

export function useLanguageName(): (tag: string) => string {
  const locale = useLanguage()
  return useMemo(() => (tag: string) => languageName(tag, locale), [locale])
}
