import fs from 'node:fs/promises'
import path from 'node:path'
import React from 'react'
import { describe, expect, it } from 'vitest'

const ROOT_DIR = process.cwd()

function flattenLocaleKeys(obj: unknown, prefix = ''): Map<string, string> {
  const out = new Map<string, string>()
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error(`Expected locale object at "${prefix || '<root>'}"`)
  }
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    const fullKey = prefix ? `${prefix}.${key}` : key
    if (typeof value === 'string') {
      out.set(fullKey, value)
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [nestedKey, nestedVal] of flattenLocaleKeys(value, fullKey)) {
        out.set(nestedKey, nestedVal)
      }
    } else {
      throw new Error(`Invalid locale value type at "${fullKey}"`)
    }
  }
  return out
}

function collectReactNodes(node: React.ReactNode, out: React.ReactElement[] = []): React.ReactElement[] {
  if (Array.isArray(node)) {
    for (const child of node) collectReactNodes(child, out)
    return out
  }
  if (React.isValidElement(node)) {
    out.push(node)
    const props = node.props as { children?: React.ReactNode } | undefined
    if (props?.children !== undefined) {
      collectReactNodes(props.children, out)
    }
  }
  return out
}

const FORBIDDEN_SVG_PATTERNS = [
  /<script\b/i,
  /<style\b/i,
  /<text\b/i,
  /<image\b/i,
  /<foreignObject\b/i,
  /\bon[a-z]+\s*=/i,
  /<animate\b/i,
  /<animateTransform\b/i,
  /<animateMotion\b/i,
  /<set\b/i,
  /url\(\s*['"]?\s*https?:/i,
  /javascript:/i,
]

describe('Task 8: Package Manifest, Original Whale-Girl SVG Icons & Bilingual Locales', () => {
  it('validates package.json metadata, exports, and referenced static files on disk', async () => {
    const pkgRaw = await fs.readFile(path.join(ROOT_DIR, 'package.json'), 'utf8')
    const pkg = JSON.parse(pkgRaw) as {
      name: string
      license: string
      type: string
      icon?: string
      engines?: Record<string, string>
      exports?: Record<string, string>
      files?: string[]
      dsh?: {
        manifestVersion?: number
        bundle?: { patch?: string }
        client?: { platform?: string; immediately?: boolean; inject?: string[] }
      }
    }

    expect(pkg.name).toBe('dsh-dafeiyu')
    expect(pkg.license).toBe('MIT')
    expect(pkg.type).toBe('module')
    expect(pkg.engines?.dsh).toBe('>=0.3.0-rc.1 <0.4.0')
    expect(pkg.engines?.node).toBe('^22.19.0 || >=24.0.0')
    expect(pkg.dsh?.manifestVersion).toBe(1)
    expect(pkg.dsh?.bundle?.patch).toBe('./cordis.patch.yml')

    expect(pkg.exports).toMatchObject({
      '.': './lib/index.js',
      './policy': './lib/policy.js',
      './client': './lib/client.js',
      './icon': './icon.svg',
      './locale/*.json': './locale/*.json',
      './policy/locale/*.json': './locale/policy/*.json',
      './package.json': './package.json',
    })

    const staticPaths = [
      pkg.icon,
      pkg.exports?.['./icon'],
      pkg.exports?.['./package.json'],
      pkg.dsh?.bundle?.patch,
      './LICENSE',
      './locale/en.json',
      './locale/zh.json',
      './locale/policy/en.json',
      './locale/policy/zh.json',
    ]

    for (const relPath of staticPaths) {
      expect(typeof relPath).toBe('string')
      const resolved = path.resolve(ROOT_DIR, relPath!)
      const stat = await fs.stat(resolved)
      expect(stat.isFile()).toBe(true)
    }

    const patchRaw = await fs.readFile(path.join(ROOT_DIR, 'cordis.patch.yml'), 'utf8')
    expect(patchRaw).toContain('dsh-dafeiyu')
    expect(patchRaw).toContain('dsh-dafeiyu/policy')
  })

  it('validates icon.svg geometry constraints, transparent background, and sanitization rules', async () => {
    const iconPath = path.join(ROOT_DIR, 'icon.svg')
    const raw = await fs.readFile(iconPath, 'utf8')
    const byteLength = Buffer.byteLength(raw, 'utf8')

    expect(byteLength).toBeGreaterThan(0)
    expect(byteLength).toBeLessThanOrEqual(256 * 1024)

    expect(raw).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(raw).toContain('width="36"')
    expect(raw).toContain('height="36"')
    expect(raw).toContain('viewBox="0 0 36 36"')

    for (const pattern of FORBIDDEN_SVG_PATTERNS) {
      expect(raw).not.toMatch(pattern)
    }

    // Must not render a full-canvas background tile (rect/circle covering 36x36)
    expect(raw).not.toMatch(/<rect\b[^>]*(width=["']36["']|height=["']36["'])/i)
    expect(raw).not.toMatch(/<circle\b[^>]*cx=["']18["'][^>]*cy=["']18["'][^>]*r=["']1[78]["']/i)
    expect(raw).not.toMatch(/\bNaN\b|\bundefined\b/)
  })

  it('validates WhaleSidebarIcon and WhaleBrandIcon React components in src/client/icons.ts', async () => {
    const iconSource = await fs.readFile(path.join(ROOT_DIR, 'src/client/icons.ts'), 'utf8')
    expect(iconSource).not.toContain('@deepseek-ai/')
    expect(iconSource).not.toContain('node:')

    const mod = await import('../src/client/icons.js')
    expect(typeof mod.WhaleSidebarIcon).toBe('function')
    expect(typeof mod.WhaleBrandIcon).toBe('function')

    const sidebarDefault = mod.WhaleSidebarIcon()
    expect(React.isValidElement(sidebarDefault)).toBe(true)
    expect(sidebarDefault.type).toBe('svg')
    expect(sidebarDefault.props).toMatchObject({
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    })
    expect(Number((sidebarDefault.props as Record<string, unknown>).strokeWidth)).toBe(1.75)

    const sidebarCustom = mod.WhaleSidebarIcon({ size: 18, className: 'dfy-sidebar-icon' })
    expect(sidebarCustom.props).toMatchObject({
      width: 18,
      height: 18,
      className: 'dfy-sidebar-icon',
    })

    const sidebarNodes = collectReactNodes(sidebarDefault)
    expect(sidebarNodes.length).toBeGreaterThan(2)
    for (const el of sidebarNodes) {
      expect(typeof el.type).toBe('string')
      expect(['script', 'style', 'text', 'image', 'foreignObject', 'animate', 'set']).not.toContain(
        String(el.type),
      )
      for (const propKey of Object.keys(el.props as Record<string, unknown>)) {
        expect(propKey).not.toMatch(/^on[A-Z]/)
      }
    }

    const brandDefault = mod.WhaleBrandIcon()
    expect(React.isValidElement(brandDefault)).toBe(true)
    expect(brandDefault.type).toBe('svg')
    expect(brandDefault.props).toMatchObject({
      viewBox: '0 0 36 36',
      width: 36,
      height: 36,
    })

    const brandCustom = mod.WhaleBrandIcon({ size: 24, className: 'dfy-brand-icon' })
    expect(brandCustom.props).toMatchObject({
      width: 24,
      height: 24,
      className: 'dfy-brand-icon',
    })

    const brandNodes = collectReactNodes(brandDefault)
    const serializedBrand = JSON.stringify(brandNodes.map((n) => ({ type: n.type, props: n.props })))
    for (const hex of ['#5B82C4', '#2C3E66', '#F8FAFC', '#67B7D1', '#F2B8C6']) {
      expect(serializedBrand.toUpperCase()).toContain(hex)
    }
    const iconSvgRaw = await fs.readFile(path.join(ROOT_DIR, 'icon.svg'), 'utf8')
    const svgPathDs = [...iconSvgRaw.matchAll(/d="([^"]+)"/g)].map((m) => m[1])
    const brandPathDs = brandNodes
      .filter((n) => n.type === 'path')
      .map((n) => (n.props as { d?: string }).d)
    expect(brandPathDs).toEqual(svgPathDs)
    for (const el of brandNodes) {
      expect(['script', 'style', 'text', 'image', 'foreignObject', 'animate', 'set']).not.toContain(
        String(el.type),
      )
      for (const propKey of Object.keys(el.props as Record<string, unknown>)) {
        expect(propKey).not.toMatch(/^on[A-Z]/)
      }
    }
  })

  it('validates bilingual root and policy locale files for key parity, hygiene, and sentence case', async () => {
    const pairs = [
      {
        enPath: path.join(ROOT_DIR, 'locale/en.json'),
        zhPath: path.join(ROOT_DIR, 'locale/zh.json'),
        expectedEnTitle: 'Dafeiyu',
        expectedZhTitle: '大肥鱼',
      },
      {
        enPath: path.join(ROOT_DIR, 'locale/policy/en.json'),
        zhPath: path.join(ROOT_DIR, 'locale/policy/zh.json'),
        expectedEnTitle: 'Dafeiyu policy',
        expectedZhTitle: '大肥鱼策略',
      },
    ]

    for (const pair of pairs) {
      const enRaw = await fs.readFile(pair.enPath, 'utf8')
      const zhRaw = await fs.readFile(pair.zhPath, 'utf8')

      for (const raw of [enRaw, zhRaw]) {
        expect(raw).not.toMatch(/AgentKB/i)
        expect(raw).not.toMatch(/C:\\\\?Users/i)
        expect(raw).not.toMatch(/\/Users\/[A-Za-z0-9_.-]+/)
      }

      const enJson = JSON.parse(enRaw) as Record<string, unknown>
      const zhJson = JSON.parse(zhRaw) as Record<string, unknown>

      const enMap = flattenLocaleKeys(enJson)
      const zhMap = flattenLocaleKeys(zhJson)

      expect([...enMap.keys()].sort()).toEqual([...zhMap.keys()].sort())

      expect(enMap.get('meta.title')).toBe(pair.expectedEnTitle)
      expect(zhMap.get('meta.title')).toBe(pair.expectedZhTitle)
      expect((enMap.get('meta.description') ?? '').trim().length).toBeGreaterThan(10)
      expect((zhMap.get('meta.description') ?? '').trim().length).toBeGreaterThan(4)

      for (const [key, val] of enMap) {
        expect(val.trim().length, `Empty en key: ${key}`).toBeGreaterThan(0)
      }
      for (const [key, val] of zhMap) {
        expect(val.trim().length, `Empty zh key: ${key}`).toBeGreaterThan(0)
      }

      // Check English sentence case on non-proper-noun trailing words
      const ALLOWED_CAPS = new Set([
        'Dafeiyu',
        'DSH',
        'Codex',
        'AGY',
        'GitHub',
        'HANDOFF.md',
        'USER.md',
        'MEMORY.md',
        'HABITS.md',
        'PROMPT.md',
        'M1',
        'M2',
        'M3',
        'PID',
        'UTC',
        'HH:MM',
      ])
      for (const [key, val] of enMap) {
        const words = val.split(/\s+/).filter(Boolean)
        for (let i = 1; i < words.length; i += 1) {
          const cleaned = words[i]!.replace(/^[(["']+|[,.;:!?)"'\]]+$/g, '')
          if (!cleaned || cleaned.startsWith('{') || /^[A-Z0-9._:-]+$/.test(cleaned)) continue
          if (ALLOWED_CAPS.has(cleaned)) continue
          // Trailing words in labels/titles should not start with uppercase unless following sentence punctuation
          const prevWord = words[i - 1]!
          if (/[.!?]$/.test(prevWord)) continue
          expect(
            /^[A-Z][a-z]/.test(cleaned),
            `Expected sentence case (not Title Case) for "${cleaned}" in en key "${key}": "${val}"`,
          ).toBe(false)
        }
      }
    }
  })
})
