import { createHash, randomBytes } from 'node:crypto'

// Crockford Base32 alphabet in strict ASCII ascending order ('0'-'9' < 'a'-'z')
// so fixed-width timestamps preserve lexicographical sort order.
const BASE32_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'
const TIME_WIDTH = 10
const RANDOM_WIDTH = 10

function encodeBase32Time(ms: number): string {
  let value = Math.max(0, Math.floor(ms))
  const chars = new Array<string>(TIME_WIDTH)
  for (let i = TIME_WIDTH - 1; i >= 0; i -= 1) {
    chars[i] = BASE32_ALPHABET[value % 32]!
    value = Math.floor(value / 32)
  }
  return chars.join('')
}

function randomBase32(length: number): string {
  const bytes = randomBytes(length)
  let out = ''
  for (let i = 0; i < length; i += 1) {
    out += BASE32_ALPHABET[bytes[i]! & 31]!
  }
  return out
}

/** Generate a lexicographically sortable ULID-like identifier with optional prefix. */
export function createId(prefix?: string, nowMs: number = Date.now()): string {
  const body = `${encodeBase32Time(nowMs)}${randomBase32(RANDOM_WIDTH)}`
  return prefix ? `${prefix}_${body}` : body
}

/** Compute lowercase hexadecimal SHA-256 digest of a string or byte buffer. */
export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex')
}
