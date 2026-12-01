// Byte-level helpers for the two files a sound sticker is made of: an animated WebP and an Ogg/Opus clip.
// Pure functions (no DOM), so they run under `node --test` too.

const ascii = (text) => new TextEncoder().encode(text)
const fourcc = (bytes, at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3])

/** Splits a WebP file into its RIFF chunks. */
export function webpChunks(bytes) {
  if (bytes.length < 12 || fourcc(bytes, 0) !== 'RIFF' || fourcc(bytes, 8) !== 'WEBP') {
    throw new Error('Not a WebP file')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks = []
  let at = 12
  while (at + 8 <= bytes.length) {
    const id = fourcc(bytes, at)
    const size = view.getUint32(at + 4, true)
    const end = at + 8 + size
    if (end > bytes.length) throw new Error(`WebP chunk ${id} runs past the end of the file`)
    chunks.push({ id, data: bytes.subarray(at + 8, end) })
    at = end + (size & 1)
  }
  return chunks
}

function joinChunks(chunks) {
  const total = chunks.reduce((sum, c) => sum + 8 + c.data.length + (c.data.length & 1), 0)
  const out = new Uint8Array(12 + total)
  const view = new DataView(out.buffer)
  out.set(ascii('RIFF'), 0)
  view.setUint32(4, 4 + total, true)
  out.set(ascii('WEBP'), 8)
  let at = 12
  for (const { id, data } of chunks) {
    out.set(ascii(id), at)
    view.setUint32(at + 4, data.length, true)
    out.set(data, at + 8)
    at += 8 + data.length + (data.length & 1)
  }
  return out
}

/** Canvas size, frame count and total duration of an animated WebP. */
export function webpInfo(bytes) {
  const chunks = webpChunks(bytes)
  const vp8x = chunks.find((c) => c.id === 'VP8X')
  let width = 0
  let height = 0
  if (vp8x) {
    const d = vp8x.data
    width = 1 + (d[4] | (d[5] << 8) | (d[6] << 16))
    height = 1 + (d[7] | (d[8] << 8) | (d[9] << 16))
  }
  let frames = 0
  let durationMs = 0
  for (const c of chunks) {
    if (c.id !== 'ANMF') continue
    frames++
    durationMs += c.data[12] | (c.data[13] << 8) | (c.data[14] << 16)
  }
  return { width, height, frames, durationMs, animated: frames > 0, hasExif: chunks.some((c) => c.id === 'EXIF') }
}

/**
 * WhatsApp reads a sticker's details from an EXIF block: a big-endian TIFF with one tag (0x5741, "WA")
 * whose value is JSON (pack id, emojis, and for sound stickers the SHA-256 of the sound).
 */
export function stickerExif(meta) {
  const json = ascii(JSON.stringify(meta))
  const out = new Uint8Array(26 + json.length)
  const view = new DataView(out.buffer)
  out.set([0x4d, 0x4d, 0x00, 0x2a], 0) // "MM", 42: big-endian TIFF
  view.setUint32(4, 8) // first IFD at offset 8
  view.setUint16(8, 1) // one entry
  view.setUint16(10, 0x5741) // tag "WA"
  view.setUint16(12, 7) // type UNDEFINED (raw bytes)
  view.setUint32(14, json.length)
  view.setUint32(18, 26) // value offset
  view.setUint32(22, 0) // no next IFD
  out.set(json, 26)
  return out
}

export function readStickerExif(bytes) {
  const exif = webpChunks(bytes).find((c) => c.id === 'EXIF')?.data
  if (!exif || exif.length < 26) return null
  const view = new DataView(exif.buffer, exif.byteOffset, exif.byteLength)
  if (view.getUint16(10) !== 0x5741) return null
  const length = view.getUint32(14)
  const offset = view.getUint32(18)
  return JSON.parse(new TextDecoder().decode(exif.subarray(offset, offset + length)))
}

/** Returns a copy of the WebP with the EXIF block set (replacing any existing one) and the VP8X flag on. */
export function withExif(bytes, exif) {
  const chunks = webpChunks(bytes).filter((c) => c.id !== 'EXIF')
  const vp8x = chunks.find((c) => c.id === 'VP8X')
  if (!vp8x) throw new Error('Expected an extended (VP8X) WebP; animated WebPs always have one')
  const flags = new Uint8Array(vp8x.data)
  flags[0] |= 0x08 // EXIF present
  vp8x.data = flags
  // The container spec puts EXIF after the image data.
  chunks.push({ id: 'EXIF', data: exif })
  return joinChunks(chunks)
}

/**
 * Same pack name + author → same UUID-shaped id, so WhatsApp groups those stickers as one pack.
 * With neither set, every sticker gets its own random pack.
 */
export async function packIdFor(packName = '', publisher = '') {
  if (!packName && !publisher) return crypto.randomUUID()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', ascii(`sound-sticker-studio|${packName}|${publisher}`)))
  const hex = Array.from(digest.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export async function sha256Base64(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  let binary = ''
  for (const b of digest) binary += String.fromCharCode(b)
  return btoa(binary)
}

/** Length of an Ogg/Opus file in seconds, from the last page's granule position minus the pre-skip. */
export function oggOpusDuration(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let preSkip = 0
  const head = indexOf(bytes, ascii('OpusHead'), 0)
  if (head >= 0) preSkip = view.getUint16(head + 10, true)
  let last = -1
  for (let at = bytes.length - 27; at >= 0; at--) {
    if (bytes[at] === 0x4f && fourcc(bytes, at) === 'OggS') {
      last = at
      break
    }
  }
  if (last < 0) throw new Error('Not an Ogg file')
  const granule = Number(view.getBigUint64(last + 6, true))
  return Math.max(0, (granule - preSkip) / 48000)
}

function indexOf(haystack, needle, from) {
  outer: for (let i = from; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer
    return i
  }
  return -1
}
