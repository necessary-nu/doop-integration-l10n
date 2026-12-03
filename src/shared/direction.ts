/**
 * Which way a language is written, from its BCP 47 tag: a script subtag decides when there is one (`az-Arab` is
 * right to left, `ku-Latn` left to right), else the language. A translated element whose language runs the other
 * way from the canvas's source gets a `dir` of its own (`apply`), so Arabic shown in an English design reads right
 * to left, and English shown in an Arabic one left to right.
 */

export type Direction = 'ltr' | 'rtl'

/** Scripts written right to left (ISO 15924, lower-cased). */
const RTL_SCRIPTS = new Set(['adlm', 'arab', 'hebr', 'mand', 'mend', 'nkoo', 'rohg', 'samr', 'syrc', 'thaa'])

/** Languages written right to left in their usual script. */
const RTL_LANGUAGES = new Set([
  'ar',
  'arc',
  'azb',
  'ckb',
  'dv',
  'fa',
  'he',
  'iw',
  'ji',
  'ks',
  'nqo',
  'pnb',
  'prs',
  'ps',
  'sd',
  'syr',
  'ug',
  'ur',
  'yi',
])

export function direction(tag: string): Direction {
  const [language = '', ...subtags] = tag.toLowerCase().split('-')
  const script = subtags.find((subtag) => /^[a-z]{4}$/.test(subtag))
  if (script) return RTL_SCRIPTS.has(script) ? 'rtl' : 'ltr'
  return RTL_LANGUAGES.has(language) ? 'rtl' : 'ltr'
}
