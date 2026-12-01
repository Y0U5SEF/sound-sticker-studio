import assert from 'node:assert/strict'
import { test } from 'node:test'
import { oggOpusDuration, packIdFor, readStickerExif, stickerExif, webpChunks, webpInfo, withExif } from '../extension/editor/formats.js'

const enc = (s) => new TextEncoder().encode(s)

function chunk(id, data) {
  const pad = data.length & 1
  const out = new Uint8Array(8 + data.length + pad)
  out.set(enc(id), 0)
  new DataView(out.buffer).setUint32(4, data.length, true)
  out.set(data, 8)
  return out
}

function riff(...chunks) {
  const body = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(12 + body)
  out.set(enc('RIFF'), 0)
  new DataView(out.buffer).setUint32(4, 4 + body, true)
  out.set(enc('WEBP'), 8)
  let at = 12
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

function anmf(durationMs) {
  const d = new Uint8Array(17) // header (16) + 1 byte of fake frame data: odd length exercises padding
  d[12] = durationMs & 0xff
  d[13] = (durationMs >> 8) & 0xff
  return chunk('ANMF', d)
}

function fakeAnimatedWebp() {
  const vp8x = new Uint8Array(10)
  vp8x[0] = 0x02 | 0x10 // animation + alpha
  vp8x[4] = 511 & 0xff
  vp8x[5] = 511 >> 8
  vp8x[7] = 511 & 0xff
  vp8x[8] = 511 >> 8
  return riff(chunk('VP8X', vp8x), chunk('ANIM', new Uint8Array(6)), anmf(33), anmf(34), anmf(33))
}

test('webpInfo reads canvas, frames and duration', () => {
  const info = webpInfo(fakeAnimatedWebp())
  assert.deepEqual(info, { width: 512, height: 512, frames: 3, durationMs: 100, animated: true, hasExif: false })
})

test('withExif adds the WhatsApp metadata, sets the flag and keeps the RIFF size right', () => {
  const meta = { 'sticker-pack-id': 'abc', emojis: ['🔊'], 'sound-sha256': 'xyz=' }
  const out = withExif(fakeAnimatedWebp(), stickerExif(meta))
  const view = new DataView(out.buffer)
  assert.equal(view.getUint32(4, true), out.length - 8)
  const chunks = webpChunks(out)
  assert.deepEqual(chunks.map((c) => c.id), ['VP8X', 'ANIM', 'ANMF', 'ANMF', 'ANMF', 'EXIF'])
  assert.equal(chunks[0].data[0] & 0x08, 0x08)
  assert.equal(chunks[0].data[0] & 0x12, 0x12, 'keeps animation and alpha flags')
  assert.deepEqual(readStickerExif(out), meta)
  assert.equal(webpInfo(out).frames, 3)
})

test('withExif replaces an existing EXIF block instead of adding a second', () => {
  const once = withExif(fakeAnimatedWebp(), stickerExif({ emojis: ['a'] }))
  const twice = withExif(once, stickerExif({ emojis: ['b'] }))
  assert.equal(webpChunks(twice).filter((c) => c.id === 'EXIF').length, 1)
  assert.deepEqual(readStickerExif(twice), { emojis: ['b'] })
})

test('packIdFor is stable per pack name + author and random without them', async () => {
  const a = await packIdFor('Memes', 'Youssef')
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  assert.equal(await packIdFor('Memes', 'Youssef'), a)
  assert.notEqual(await packIdFor('Memes', 'Someone'), a)
  assert.notEqual(await packIdFor(), await packIdFor())
})

test('oggOpusDuration uses the last granule minus pre-skip', () => {
  const page = (granule, payload) => {
    const p = new Uint8Array(27 + payload.length)
    p.set(enc('OggS'), 0)
    new DataView(p.buffer).setBigUint64(6, BigInt(granule), true)
    p.set(payload, 27)
    return p
  }
  const head = new Uint8Array(19)
  head.set(enc('OpusHead'), 0)
  new DataView(head.buffer).setUint16(10, 312, true)
  const pages = [page(0, head), page(48000, new Uint8Array(10)), page(312 + 48000 * 2.5, new Uint8Array(10))]
  const bytes = new Uint8Array(pages.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of pages) {
    bytes.set(p, at)
    at += p.length
  }
  assert.equal(oggOpusDuration(bytes), 2.5)
})
