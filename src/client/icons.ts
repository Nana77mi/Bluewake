import * as React from 'react'

const h = React.createElement

export interface WhaleIconProps extends Omit<React.SVGProps<SVGSVGElement>, 'children'> {
  size?: number
  className?: string
}

/**
 * Monochrome 24x24 sidebar icon depicting Dafeiyu's original chibi whale-girl.
 * Uses optically balanced stroke weights (1.4 outer / 1.15 inner) and evenodd
 * eye-highlight cutouts so it stays crisp at 16–24px in both light and dark themes.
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
    // Ahoge
    h('path', { d: 'M 11.4 5.2 C 11.1 3.0, 13.7 2.2, 15.6 3.2' }),
    // Scalloped maid headband (outer & inner rim)
    h('path', {
      d: 'M 4.4 10.9 C 4.3 8.3, 6.0 6.8, 8.1 6.5 C 9.2 5.4, 10.6 5.0, 12.0 5.0 C 13.4 5.0, 14.8 5.4, 15.9 6.5 C 18.0 6.8, 19.7 8.3, 19.6 10.9',
    }),
    h('path', {
      d: 'M 5.3 11.1 C 6.9 8.7, 9.2 7.8, 12.0 7.8 C 14.8 7.8, 17.1 8.7, 18.7 11.1',
      strokeWidth: 1.15,
    }),
    // Fluffy side hair locks framing cheeks
    h('path', { d: 'M 4.4 10.9 C 3.5 13.6, 3.6 17.2, 4.9 20.1 C 5.3 21.0, 6.3 21.2, 6.9 20.5' }),
    h('path', { d: 'M 19.6 10.9 C 20.5 13.6, 20.4 17.2, 19.1 20.1 C 18.7 21.0, 17.7 21.2, 17.1 20.5' }),
    // Sleek drooping whale-fin ears
    h('path', { d: 'M 3.9 14.1 C 1.9 14.7, 1.2 16.0, 2.1 16.8 C 2.7 17.2, 3.5 17.0, 4.0 16.6' }),
    h('path', { d: 'M 20.1 14.1 C 22.1 14.7, 22.8 16.0, 21.9 16.8 C 21.3 17.2, 20.5 17.0, 20.0 16.6' }),
    // Chubby cheek & chin contour
    h('path', { d: 'M 5.8 13.9 C 5.6 18.7, 7.5 20.6, 12.0 20.6 C 16.5 20.6, 18.4 18.7, 18.2 13.9' }),
    // Soft parted curtain bangs
    h('path', { d: 'M 5.7 14.2 C 7.9 13.2, 9.7 11.6, 10.8 9.8', strokeWidth: 1.15 }),
    h('path', { d: 'M 18.3 14.2 C 16.1 13.2, 14.3 11.6, 13.2 9.8', strokeWidth: 1.15 }),
    // Eyes with theme-safe evenodd highlight cutouts
    h('path', {
      fill: 'currentColor',
      stroke: 'none',
      fillRule: 'evenodd',
      d: 'M 9.0 14.7 A 1.32 1.5 0 1 0 9.0 17.7 A 1.32 1.5 0 1 0 9.0 14.7 Z M 8.55 15.22 A 0.44 0.44 0 1 1 8.55 16.1 A 0.44 0.44 0 1 1 8.55 15.22 Z',
    }),
    h('path', {
      fill: 'currentColor',
      stroke: 'none',
      fillRule: 'evenodd',
      d: 'M 15.0 14.7 A 1.32 1.5 0 1 0 15.0 17.7 A 1.32 1.5 0 1 0 15.0 14.7 Z M 14.55 15.22 A 0.44 0.44 0 1 1 14.55 16.1 A 0.44 0.44 0 1 1 14.55 15.22 Z',
    }),
    // Small warm smile
    h('path', { d: 'M 11.4 18.4 Q 12.0 18.95, 12.6 18.4', strokeWidth: 1.05 }),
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
