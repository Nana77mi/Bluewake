import fs from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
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
    expect(pkg.license).toBe('Apache-2.0')
    expect(pkg.type).toBe('module')
    expect(pkg.engines?.dsh).toBe('>=0.3.0-rc.1 <0.5.0')
    expect(pkg.engines?.node).toBe('^22.19.0 || >=24.0.0')
    expect(pkg.dsh?.manifestVersion).toBe(1)
    expect(pkg.dsh?.bundle?.patch).toBe('./cordis.patch.yml')

    expect(pkg.exports).toMatchObject({
      '.': './lib/index.js',
      './policy': './lib/policy.js',
      './client': './lib/client.js',
      './icon': './icon.png',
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
    expect(patchRaw).toContain('sampleOverCapGlobResults: false')
    expect(patchRaw).toContain('searchTimeoutMs: 60000')
    expect(patchRaw).not.toContain('{{cwd}}')
  })

  it('validates icon.png format, 256x256 RGBA dimensions, transparent corners, and size cap', async () => {
    const iconPath = path.join(ROOT_DIR, 'icon.png')
    const buf = await fs.readFile(iconPath)
    expect(buf.byteLength).toBeGreaterThan(0)
    expect(buf.byteLength).toBeLessThanOrEqual(256 * 1024)

    // PNG signature + IHDR chunk (256x256, 8-bit RGBA color type 6)
    expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR')
    const width = buf.readUInt32BE(16)
    const height = buf.readUInt32BE(20)
    const bitDepth = buf[24]
    const colorType = buf[25]
    expect(width).toBe(256)
    expect(height).toBe(256)
    expect(bitDepth).toBe(8)
    expect(colorType).toBe(6)

    // Verify top-left corner pixel alpha is transparent (0)
    const idatChunks: Buffer[] = []
    let offset = 8
    while (offset + 8 <= buf.byteLength) {
      const length = buf.readUInt32BE(offset)
      const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
      if (type === 'IDAT') idatChunks.push(buf.subarray(offset + 8, offset + 8 + length))
      offset += 12 + length
    }
    const inflated = zlib.inflateSync(Buffer.concat(idatChunks))
    // Byte 0 is scanline 0 filter; at (0,0) all PNG filters leave raw bytes unchanged
    expect(inflated[4]).toBe(0)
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
    expect(Number((sidebarDefault.props as Record<string, unknown>).strokeWidth)).toBe(1.4)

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
    expect(brandDefault.type).toBe('img')
    expect(brandDefault.props).toMatchObject({
      width: 44,
      height: 44,
      alt: '',
      draggable: false,
      'aria-hidden': true,
    })
    const brandSrc = String((brandDefault.props as Record<string, unknown>).src ?? '')
    expect(brandSrc.startsWith('data:image/webp;base64,')).toBe(true)
    const webpBytes = Buffer.from(brandSrc.slice('data:image/webp;base64,'.length), 'base64')
    expect(webpBytes.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(webpBytes.subarray(8, 12).toString('ascii')).toBe('WEBP')
    expect(webpBytes.byteLength).toBeLessThanOrEqual(64 * 1024)

    const brandCustom = mod.WhaleBrandIcon({ size: 24, className: 'dfy-brand-icon', alt: 'Dafeiyu' })
    expect(brandCustom.props).toMatchObject({
      width: 24,
      height: 24,
      className: 'dfy-brand-icon',
      alt: 'Dafeiyu',
    })
    expect((brandCustom.props as Record<string, unknown>)['aria-hidden']).toBeUndefined()
    for (const propKey of Object.keys(brandDefault.props as Record<string, unknown>)) {
      expect(propKey).not.toMatch(/^on[A-Z]/)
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
        expect(raw).not.toMatch(/\bM[123](?:\.5)?\b/)
        expect(raw).not.toMatch(/兼容视图|兼容模式|旧版工作区|遗留工作区|旧版工作台/)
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
        'DeepSeek',
        'Harness',
        'DSH',
        'Codex',
        'AGY',
        'GitHub',
        'Markdown',
        'Antigravity',
        'HANDOFF.md',
        'USER.md',
        'MEMORY.md',
        'HABITS.md',
        'PROMPT.md',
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
