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

// Inlined 128x128 transparent WebP matching the package root icon.png artwork.
const BRAND_ICON_DATA_URI = 'data:image/webp;base64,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'

/**
 * Full-color Dafeiyu mascot icon matching the package icon.png artwork.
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
