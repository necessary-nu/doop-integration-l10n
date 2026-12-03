import type { SVGProps } from 'react'

/* Lucide's languages, chevron-down, x and check at Doop's stroke (`ICON_STROKE`, 1.15): the editor's icon set is
   not part of the client API. */

function Glyph({ size = 14, children, ...props }: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.15}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...props}
    >
      {children}
    </svg>
  )
}

export function LanguagesGlyph(props: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <Glyph {...props}>
      <path d="m5 8 6 6" />
      <path d="m4 14 6-6 2-3" />
      <path d="M2 5h12" />
      <path d="M7 2h1" />
      <path d="m22 22-5-10-5 10" />
      <path d="M14 18h6" />
    </Glyph>
  )
}

export function ChevronGlyph(props: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <Glyph {...props}>
      <path d="m6 9 6 6 6-6" />
    </Glyph>
  )
}

export function CloseGlyph(props: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <Glyph {...props}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </Glyph>
  )
}

export function CheckGlyph(props: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <Glyph {...props}>
      <path d="M20 6 9 17l-5-5" />
    </Glyph>
  )
}
