import * as React from 'react'

const h = React.createElement

export interface WhaleIconProps extends Omit<React.SVGProps<SVGSVGElement>, 'children'> {
  size?: number
  className?: string
}

/**
 * Monochrome 24x24 sidebar icon depicting Dafeiyu's original whale-girl silhouette.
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
      strokeWidth: 1.75,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      ...(className ? { className } : {}),
    },
    h('path', { d: 'M 11.8 6.2 Q 11.6 3.2 14.5 2.7' }),
    h('path', {
      d: 'M 5.8 9.6 Q 7.4 7.0 9.8 7.5 Q 12.0 5.3 14.2 7.5 Q 16.6 7.0 18.2 9.6',
    }),
    h('path', {
      d: 'M 5.8 9.6 C 5.0 13.5, 5.5 20.4, 12.0 20.4 C 18.5 20.4, 19.0 13.5, 18.2 9.6',
    }),
    h('path', {
      d: 'M 5.6 11.4 C 3.4 10.6, 2.2 12.4, 2.5 15.0 C 2.7 16.1, 4.1 16.3, 5.7 15.4',
    }),
    h('path', {
      d: 'M 18.4 11.4 C 20.6 10.6, 21.8 12.4, 21.5 15.0 C 21.3 16.1, 19.9 16.3, 18.3 15.4',
    }),
    h('path', {
      d: 'M 5.6 11.8 Q 8.8 10.4 12.0 11.8 Q 15.2 10.4 18.4 11.8',
    }),
    h('circle', { cx: 9.2, cy: 15.3, r: 1.15, fill: 'currentColor', stroke: 'none' }),
    h('circle', { cx: 14.8, cy: 15.3, r: 1.15, fill: 'currentColor', stroke: 'none' }),
  )
}

/**
 * Full-color 36x36 Dafeiyu mascot icon matching the package icon.svg artwork.
 */
export function WhaleBrandIcon(props: WhaleIconProps = {}): React.ReactElement {
  const { size = 36, className, width, height, ...rest } = props
  return h(
    'svg',
    {
      ...rest,
      width: width ?? size,
      height: height ?? size,
      viewBox: '0 0 36 36',
      fill: 'none',
      ...(className ? { className } : {}),
    },
    h('path', {
      d: 'M 17.4 10.3 C 16.7 7.4, 18.5 5.2, 21.6 5.3 C 19.9 6.7, 19.2 8.4, 19.0 10.3 Z',
      fill: '#5B82C4',
      stroke: '#2C3E66',
      strokeWidth: 1.35,
      strokeLinejoin: 'round',
    }),
    h('path', {
      d: 'M 9.3 17.0 C 6.2 16.0, 4.3 18.4, 4.5 21.8 C 4.7 23.3, 6.5 23.6, 9.5 22.4 Z',
      fill: '#5B82C4',
      stroke: '#2C3E66',
      strokeWidth: 1.35,
      strokeLinejoin: 'round',
    }),
    h('path', {
      d: 'M 8.9 18.5 C 7.0 18.1, 5.7 19.4, 5.7 21.4 C 6.6 22.0, 8.0 21.9, 9.1 21.2 Z',
      fill: '#67B7D1',
    }),
    h('path', {
      d: 'M 26.7 17.0 C 29.8 16.0, 31.7 18.4, 31.5 21.8 C 31.3 23.3, 29.5 23.6, 26.5 22.4 Z',
      fill: '#5B82C4',
      stroke: '#2C3E66',
      strokeWidth: 1.35,
      strokeLinejoin: 'round',
    }),
    h('path', {
      d: 'M 27.1 18.5 C 29.0 18.1, 30.3 19.4, 30.3 21.4 C 29.4 22.0, 28.0 21.9, 26.9 21.2 Z',
      fill: '#67B7D1',
    }),
    h('path', {
      d: 'M 18 10.2 C 11.4 10.2, 8.2 14.4, 8.2 21.0 C 8.2 25.2, 9.0 28.2, 10.4 29.4 C 11.5 30.2, 12.6 29.6, 13.0 28.0 L 23.0 28.0 C 23.4 29.6, 24.5 30.2, 25.6 29.4 C 27.0 28.2, 27.8 25.2, 27.8 21.0 C 27.8 14.4, 24.6 10.2, 18 10.2 Z',
      fill: '#5B82C4',
      stroke: '#2C3E66',
      strokeWidth: 1.35,
      strokeLinejoin: 'round',
    }),
    h('path', {
      d: 'M 10.8 17.9 C 10.5 25.8, 13.2 30.0, 18 30.0 C 22.8 30.0, 25.5 25.8, 25.2 17.9 C 24.8 14.6, 21.8 13.6, 18 13.6 C 14.2 13.6, 11.2 14.6, 10.8 17.9 Z',
      fill: '#FFF3EE',
      stroke: '#2C3E66',
      strokeWidth: 1.3,
      strokeLinejoin: 'round',
    }),
    h('path', {
      d: 'M 10.3 20.2 C 10.1 14.4, 13.0 11.4, 18 11.4 C 23.0 11.4, 25.9 14.4, 25.7 20.2 C 25.2 18.2, 24.4 17.0, 23.5 16.4 C 22.7 17.8, 21.0 18.1, 19.6 17.0 C 18.9 16.3, 18.3 15.4, 18.0 14.6 C 17.7 15.4, 17.1 16.3, 16.4 17.0 C 15.0 18.1, 13.3 17.8, 12.5 16.4 C 11.6 17.0, 10.8 18.2, 10.3 20.2 Z',
      fill: '#5B82C4',
    }),
    h('path', {
      d: 'M 10.3 20.2 C 10.8 18.2, 11.6 17.0, 12.5 16.4 C 13.3 17.8, 15.0 18.1, 16.4 17.0 C 17.1 16.3, 17.7 15.4, 18.0 14.6 C 18.3 15.4, 18.9 16.3, 19.6 17.0 C 21.0 18.1, 22.7 17.8, 23.5 16.4 C 24.4 17.0, 25.2 18.2, 25.7 20.2',
      fill: 'none',
      stroke: '#2C3E66',
      strokeWidth: 1.25,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
    h('path', {
      d: 'M 9.5 14.4 Q 9.7 12.4, 11.9 12.0 Q 13.3 10.4, 15.6 10.3 Q 18.0 9.0, 20.4 10.3 Q 22.7 10.4, 24.1 12.0 Q 26.3 12.4, 26.5 14.4 C 24.3 12.9, 21.4 12.2, 18.0 12.2 C 14.6 12.2, 11.7 12.9, 9.5 14.4 Z',
      fill: '#F8FAFC',
      stroke: '#2C3E66',
      strokeWidth: 1.25,
      strokeLinejoin: 'round',
    }),
    h('path', {
      d: 'M 24.3 12.2 C 23.1 10.8, 22.0 11.6, 22.7 12.8 C 23.2 13.4, 23.9 13.1, 24.3 12.7 Z',
      fill: '#67B7D1',
      stroke: '#2C3E66',
      strokeWidth: 1.05,
      strokeLinejoin: 'round',
    }),
    h('path', {
      d: 'M 25.3 12.7 C 26.3 12.2, 27.3 13.0, 26.6 14.1 C 25.9 14.7, 25.2 13.9, 25.1 13.2 Z',
      fill: '#67B7D1',
      stroke: '#2C3E66',
      strokeWidth: 1.05,
      strokeLinejoin: 'round',
    }),
    h('circle', {
      cx: 24.8,
      cy: 12.6,
      r: 0.85,
      fill: '#67B7D1',
      stroke: '#2C3E66',
      strokeWidth: 1.05,
    }),
    h('ellipse', { cx: 14.2, cy: 22.4, rx: 1.75, ry: 2.1, fill: '#2C3E66' }),
    h('ellipse', { cx: 14.2, cy: 23.4, rx: 1.05, ry: 0.7, fill: '#67B7D1' }),
    h('circle', { cx: 13.5, cy: 21.4, r: 0.68, fill: '#FFFFFF' }),
    h('ellipse', { cx: 21.8, cy: 22.4, rx: 1.75, ry: 2.1, fill: '#2C3E66' }),
    h('ellipse', { cx: 21.8, cy: 23.4, rx: 1.05, ry: 0.7, fill: '#67B7D1' }),
    h('circle', { cx: 21.1, cy: 21.4, r: 0.68, fill: '#FFFFFF' }),
    h('ellipse', { cx: 12.3, cy: 25.2, rx: 1.35, ry: 0.75, fill: '#F2B8C6' }),
    h('ellipse', { cx: 23.7, cy: 25.2, rx: 1.35, ry: 0.75, fill: '#F2B8C6' }),
    h('path', {
      d: 'M 16.8 25.8 Q 18.0 26.9 19.2 25.8',
      fill: 'none',
      stroke: '#2C3E66',
      strokeWidth: 1.05,
      strokeLinecap: 'round',
    }),
  )
}
