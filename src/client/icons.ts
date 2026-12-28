import * as React from 'react'

const h = React.createElement

export interface WhaleIconProps extends Omit<React.SVGProps<SVGSVGElement>, 'children'> {
  size?: number
  className?: string
}

/**
 * Monochrome 24x24 sidebar icon depicting Dafeiyu's tilted chibi whale-girl.
 * Faithfully matches the scalloped headband, tilted ahoge, open fin-ears, parted bangs,
 * expressive hollow-sparkle eyes, and twin lower tufts so it stays crisp at 16–24px
 * in both light and dark themes.
 */
export function WhaleSidebarIcon(props: WhaleIconProps = {}): React.ReactElement {
  const { size = 24, className, width, height, ...rest } = props
  return h(
    'svg',
    {
      ...rest,
      width: width ?? size,
      height: height ?? size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.4,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      ...(className ? { className } : {}),
    },
    // Tilted top ahoge
    h('path', { d: 'M 9.4 1.8 C 11.4 1.2, 13.7 1.6, 14.2 3.1', strokeWidth: 1.25 }),
    // Scalloped maid cap outer contour (slightly tilted right)
    h('path', {
      d: 'M 5.6 7.4 C 5.0 5.4, 5.7 4.2, 7.6 4.0 C 9.3 2.9, 13.6 2.8, 15.8 4.1 C 18.4 4.2, 20.1 5.3, 20.1 7.6 C 20.1 8.5, 19.9 9.3, 19.6 10.0',
      strokeWidth: 1.3,
    }),
    // Headband inner arch
    h('path', {
      d: 'M 6.0 7.5 C 8.6 5.2, 13.4 5.1, 17.5 7.4 C 18.6 8.1, 19.3 9.0, 19.6 10.0',
      strokeWidth: 1.15,
    }),
    // Outer side hair framing the round tilted head, tucking inward softly at chin
    h('path', {
      d: 'M 5.9 7.5 C 3.8 9.4, 3.0 12.4, 3.5 15.3 C 3.9 17.6, 5.2 19.0, 7.2 19.6',
      strokeWidth: 1.3,
    }),
    h('path', {
      d: 'M 19.6 9.9 C 21.1 11.7, 21.3 14.4, 20.2 17.1 C 19.5 18.7, 18.3 19.7, 16.5 20.3',
      strokeWidth: 1.3,
    }),
    // Open-loop whale-fin side ears
    h('path', {
      d: 'M 3.4 13.1 C 1.4 13.2, 1.2 15.2, 2.9 15.5 C 3.4 15.6, 3.7 15.4, 3.9 15.1',
      strokeWidth: 1.25,
    }),
    h('path', {
      d: 'M 20.6 14.3 C 22.5 14.5, 22.5 16.6, 20.7 16.8 C 20.2 16.9, 19.9 16.7, 19.7 16.4',
      strokeWidth: 1.25,
    }),
    // Inner face contour + parted bangs
    h('path', {
      d: 'M 10.5 9.2 C 9.2 11.2, 7.6 12.3, 6.4 13.3 L 6.3 17.5 C 6.4 18.8, 8.2 19.3, 11.7 19.6 C 15.1 19.9, 17.1 19.5, 17.7 18.1 L 18.2 14.2 C 17.3 12.6, 16.0 11.1, 14.6 9.9',
      strokeWidth: 1.15,
    }),
    // Soft right-brow bang lock
    h('path', {
      d: 'M 14.5 10.2 C 14.9 11.1, 15.4 11.8, 16.1 12.3',
      strokeWidth: 1.15,
    }),
    // Tall chibi anime eyes with crisp upper sparkle cutout (tilted subtly with head)
    h('path', {
      fill: 'currentColor',
      stroke: 'none',
      fillRule: 'evenodd',
      d: 'M 9.45 12.9 C 10.45 12.9, 11.0 13.75, 11.0 15.05 C 11.0 16.35, 10.45 17.1, 9.45 17.1 C 8.45 17.1, 7.9 16.35, 7.9 15.05 C 7.9 13.75, 8.45 12.9, 9.45 12.9 Z M 9.5 14.05 A 0.62 0.78 0 1 0 9.5 15.6 A 0.62 0.78 0 1 0 9.5 14.05 Z',
    }),
    h('path', {
      fill: 'currentColor',
      stroke: 'none',
      fillRule: 'evenodd',
      d: 'M 14.95 13.5 C 16.0 13.5, 16.55 14.35, 16.55 15.65 C 16.55 16.95, 16.0 17.75, 14.95 17.75 C 13.9 17.75, 13.35 16.95, 13.35 15.65 C 13.35 14.35, 13.9 13.5, 14.95 13.5 Z M 15.0 14.7 A 0.65 0.8 0 1 0 15.0 16.3 A 0.65 0.8 0 1 0 15.0 14.7 Z',
    }),
  )
}

export interface WhaleBrandIconProps {
  size?: number
  width?: number | string
  height?: number | string
  className?: string
  alt?: string
  style?: React.CSSProperties
  'aria-hidden'?: boolean | 'true' | 'false'
}

// Inlined 152x152 transparent WebP generated from logo-whale.png artwork.
const BRAND_ICON_DATA_URI = 'data:image/webp;base64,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'

/**
 * Full-color Dafeiyu mascot icon matching the package logo-whale.png artwork.
 */
export function WhaleBrandIcon(props: WhaleBrandIconProps = {}): React.ReactElement {
  const { size = 44, width, height, className, alt = '', style, 'aria-hidden': ariaHidden } = props
  const resolvedAriaHidden = alt.length > 0 ? ariaHidden : (ariaHidden ?? true)
  return h('img', {
    src: BRAND_ICON_DATA_URI,
    width: width ?? size,
    height: height ?? size,
    alt,
    draggable: false,
    decoding: 'async',
    ...(resolvedAriaHidden !== undefined ? { 'aria-hidden': resolvedAriaHidden } : {}),
    ...(className ? { className } : {}),
    style: { display: 'block', objectFit: 'contain', ...style },
  })
}
