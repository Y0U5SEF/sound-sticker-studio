// Turns a picture source (video, GIF or image) plus a sound into the two files of a WhatsApp sound sticker.
//
// Why this gets smoother, longer stickers than tools that encode each frame as its own WebP:
// ffmpeg's libwebp_anim encoder drives libwebp's WebPAnimEncoder, which stores only the rectangle that
// changed since the previous frame (and treats near-identical lossy pixels as unchanged). A talking head
// or a meme clip changes in a small part of the frame, so most of the size budget goes to actual motion.
// On top of that, fitToBudget searches quality per frame rate and drops fps only as a last resort.

import { FFmpeg } from '../vendor/ffmpeg/index.js'
import { oggOpusDuration, packIdFor, sha256Base64, stickerExif, webpInfo, withExif } from './formats.js'

export const SIDE = 512
export const FRAME_RATES = [30, 25, 24, 20, 15, 12, 10, 8]
const MIN_QUALITY = 30
const MAX_QUALITY = 92
const SEARCH_METHOD = 2 // fast libwebp effort while searching
const FINAL_METHOD = 5 // slower and smaller for the file we keep
const MAX_AUDIO_BYTES = 1_000_000

let ffmpegPromise = null

export function loadFfmpeg(onLog) {
  if (!ffmpegPromise) {
    ffmpegPromise = (async () => {
      const ffmpeg = new FFmpeg()
      ffmpeg.on('log', ({ message }) => onLog?.(message))
      await ffmpeg.load({
        // Relative to this file, so it works in the extension and when served for testing.
        coreURL: new URL('../vendor/core/ffmpeg-core.js', import.meta.url).href,
        wasmURL: new URL('../vendor/core/ffmpeg-core.wasm', import.meta.url).href,
      })
      return ffmpeg
    })()
    ffmpegPromise.catch(() => {
      ffmpegPromise = null
    })
  }
  return ffmpegPromise
}

async function run(ffmpeg, args, label) {
  const lines = []
  const keep = ({ message }) => {
    lines.push(message)
    if (lines.length > 40) lines.shift()
  }
  ffmpeg.on('log', keep)
  try {
    const code = await ffmpeg.exec(args)
    if (code !== 0) throw new Error(`${label} failed (ffmpeg exit ${code}):\n${lines.slice(-12).join('\n')}`)
  } finally {
    ffmpeg.off('log', keep)
  }
}

const sec = (n) => n.toFixed(3)

/**
 * @param {object} job
 * @param {'video'|'gif'|'image'} job.kind
 * @param {number} job.start       picture start in seconds (ignored for images)
 * @param {number} job.duration    sticker length in seconds
 * @param {'contain'|'cover'} job.fit
 */
function pictureArgs(job, fps, quality, method, out) {
  // Video: the same -ss/-t as encodeSound, on the same file. Input seeking while transcoding is
  // frame-accurate and both outputs start at 0, so picture and sound begin on the same instant.
  // GIFs loop to fill the sound; images are held.
  const input =
    job.kind === 'image'
      ? ['-loop', '1', '-framerate', String(fps), '-t', sec(job.duration), '-i', 'picture']
      : job.kind === 'gif'
      ? ['-stream_loop', '-1', '-t', sec(job.duration), '-i', 'picture']
      : ['-ss', sec(job.start), '-t', sec(job.duration), '-i', 'picture']
  const { crop } = job
  const scale =
    job.fit === 'cover' && crop
      ? `crop=${crop.size}:${crop.size}:${crop.x}:${crop.y},scale=${SIDE}:${SIDE}:flags=lanczos`
      : job.fit === 'cover'
      ? `scale=${SIDE}:${SIDE}:force_original_aspect_ratio=increase:flags=lanczos,crop=${SIDE}:${SIDE}`
      :`scale=${SIDE}:${SIDE}:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=${SIDE}:${SIDE}:(ow-iw)/2:(oh-ih)/2:color=black@0`
  // A light temporal denoise keeps camera noise from counting as "motion" in the diff between frames.
  const denoise = job.denoise && job.kind !== 'image' ? ',hqdn3d=0:0:3:3' : ''
  return [
    ...input,
    '-an',
    '-vf', `fps=${fps},${scale}${denoise}`,
    '-c:v', 'libwebp_anim',
    '-lossless', '0',
    '-quality', String(quality),
    '-compression_level', String(method),
    '-pix_fmt', job.fit === 'cover' ? 'yuv420p' : 'yuva420p',
    '-loop', '0',
    out,
  ]
}

async function encodePicture(ffmpeg, job, fps, quality, method, onProgress) {
  const out = `p-${fps}-${quality}-${method}.webp`
  await run(ffmpeg, pictureArgs(job, fps, quality, method, out), 'Picture encode')
  const bytes = await ffmpeg.readFile(out)
  await ffmpeg.deleteFile(out)
  onProgress?.()
  return bytes
}

/** Quality that should land just under the budget, from two (quality, size) samples on a log-size line. */
function interpolate(a, b, target) {
  if (a.q === b.q || a.size === b.size) return null
  const slope = (Math.log(b.size) - Math.log(a.size)) / (b.q - a.q)
  if (slope <= 0) return null
  return Math.floor(a.q + (Math.log(target) - Math.log(a.size)) / slope)
}

/**
 * Finds the highest frame rate (then the highest quality) whose WebP fits in budgetBytes.
 * Reports every attempt through onAttempt so the UI can show what was tried.
 */
export async function fitToBudget(job, { budgetBytes, maxFps, onAttempt, onStage }) {
  const ffmpeg = await loadFfmpeg()
  // writeFile transfers (detaches) the buffer to the worker, so hand it a copy.
  await ffmpeg.writeFile('picture', job.pictureBytes.slice())
  const target = Math.floor(budgetBytes * 0.96)
  const rates = job.kind === 'image' ? [1] : FRAME_RATES.filter((f) => f <= maxFps)
  let guess = 75
  try {
    for (const fps of rates) {
      onStage?.(`Trying ${fps} fps`)
      const tried = []
      const attempt = async (q) => {
        q = Math.max(MIN_QUALITY, Math.min(MAX_QUALITY, Math.round(q)))
        const known = tried.find((t) => t.q === q)
        if (known) return known
        const started = performance.now()
        const bytes = await encodePicture(ffmpeg, job, fps, q, SEARCH_METHOD)
        const t = { q, size: bytes.length, ms: performance.now() - started }
        tried.push(t)
        onAttempt?.({ fps, quality: q, size: t.size, ms: t.ms, fits: t.size <= target })
        return t
      }

      let best = null
      let first = await attempt(guess)
      if (first.size <= target) best = first
      // Up to three more passes, aiming at the budget from the two nearest samples.
      for (let i = 0; i < 3; i++) {
        const fits = tried.filter((t) => t.size <= target).sort((a, b) => b.q - a.q)
        const over = tried.filter((t) => t.size > target).sort((a, b) => a.q - b.q)
        best = fits[0] ?? null
        const lo = fits[0]
        const hi = over[0]
        if (lo && hi && hi.q - lo.q <= 2) break
        if (lo && lo.q >= MAX_QUALITY) break
        if (!lo && hi && hi.q <= MIN_QUALITY) break
        let next
        if (lo && hi) next = interpolate(lo, hi, target) ?? Math.floor((lo.q + hi.q) / 2)
        else if (tried.length >= 2) {
          const [a, b] = [...tried].sort((x, y) => x.q - y.q)
          next = interpolate(a, b, target) ?? (lo ? lo.q + 10 : hi.q - 15)
        } else next = lo ? lo.q + 10 : hi.q - 20
        if (lo) next = Math.max(lo.q + 1, next)
        if (hi) next = Math.min(hi.q - 1, next)
        await attempt(next)
      }
      best = tried.filter((t) => t.size <= target).sort((a, b) => b.q - a.q)[0] ?? null
      if (best) {
        onStage?.(`Final encode at ${fps} fps, quality ${best.q}`)
        // The slower method is almost always smaller; step down if it isn't.
        for (let q = best.q; q >= MIN_QUALITY; q -= 4) {
          const bytes = await encodePicture(ffmpeg, job, fps, q, FINAL_METHOD)
          onAttempt?.({ fps, quality: q, size: bytes.length, final: true, fits: bytes.length <= budgetBytes })
          if (bytes.length <= budgetBytes) return { bytes, fps, quality: q }
        }
      }
      // The next frame rate has fewer frames, so it can afford a bit more quality than the floor here.
      guess = Math.max(MIN_QUALITY + 10, Math.min(70, (tried.sort((a, b) => a.q - b.q)[0]?.q ?? 60) + 5))
    }
  } finally {
    await ffmpeg.deleteFile('picture').catch(() => {})
  }
  throw new Error(
    `Couldn't fit ${job.duration.toFixed(1)} s into ${Math.round(budgetBytes / 1000)} KB even at ${rates.at(-1)} fps. ` +
      'Shorten the clip, crop tighter, or raise the size budget.',
  )
}

/** Mono 48 kHz Opus in Ogg, the format WhatsApp uses for sticker sounds. */
export async function encodeSound({ audioBytes, start, duration, volume = 1 }) {
  const ffmpeg = await loadFfmpeg()
  await ffmpeg.writeFile('sound-in', audioBytes.slice())
  // Stay under 1 MB: 64 kbps is plenty for mono, longer clips get less.
  const bitrate = Math.max(16000, Math.min(64000, Math.floor((0.9 * MAX_AUDIO_BYTES * 8) / duration)))
  const fadeOut = Math.max(0, duration - 0.03)
  const filters = [`afade=t=in:d=0.015`, `afade=t=out:st=${sec(fadeOut)}:d=0.03`]
  if (volume !== 1) filters.unshift(`volume=${volume}`)
  try {
    await run(
      ffmpeg,
      [
        '-ss', sec(start), '-t', sec(duration), '-i', 'sound-in',
        '-vn', '-ac', '1', '-ar', '48000',
        '-af', filters.join(','),
        '-c:a', 'libopus', '-b:a', String(bitrate), '-vbr', 'on', '-application', 'audio',
        '-f', 'ogg', 'sound.ogg',
      ],
      'Sound encode',
    )
    const bytes = await ffmpeg.readFile('sound.ogg')
    await ffmpeg.deleteFile('sound.ogg')
    if (bytes.length > MAX_AUDIO_BYTES) throw new Error('The sound is over 1 MB; shorten the sticker')
    return { bytes, seconds: oggOpusDuration(bytes), bitrate }
  } finally {
    await ffmpeg.deleteFile('sound-in').catch(() => {})
  }
}

/** Adds WhatsApp's sticker metadata, tying the picture to its sound by hash. */
export async function finishSticker(webpBytes, soundBytes, { emojis = ['🔊'], packName = '', publisher = '' } = {}) {
  packName = packName.trim().slice(0, 128)
  publisher = publisher.trim().slice(0, 128)
  const meta = { 'sticker-pack-id': await packIdFor(packName, publisher), emojis }
  if (packName) meta['sticker-pack-name'] = packName
  if (publisher) meta['sticker-pack-publisher'] = publisher
  if (soundBytes) meta['sound-sha256'] = await sha256Base64(soundBytes)
  const bytes = withExif(webpBytes, stickerExif(meta))
  return { bytes, info: webpInfo(bytes), meta }
}
