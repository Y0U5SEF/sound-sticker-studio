import { createCropper } from './crop.js'
import { clampRange, createTrimmer, realDuration } from './trim.js'
import { encodeSound, finishSticker, fitToBudget, loadFfmpeg, SIDE } from './encoder.js'

const $ = (id) => document.getElementById(id)
const TAG = 'sound-sticker-studio'
// WhatsApp's own maker takes 5 s of a video's sound by default and allows custom sounds up to 10 s.
const DEFAULT_SECONDS = 5
const RECOMMENDED_SECONDS = 10
const isExtension = typeof chrome !== 'undefined' && !!chrome.runtime?.id

const state = {
  picture: null, // { file, kind, duration }
  sound: null, // File, when the sound comes from a separate file
  result: null, // { webp, ogg, seconds, fps, quality }
}

// ---------- picture ----------

function kindOf(file) {
  if (file.type === 'image/gif') return 'gif'
  if (file.type.startsWith('image/')) return 'image'
  return 'video'
}

function mediaDuration(file, tag) {
  return new Promise((resolve) => {
    const el = document.createElement(tag)
    el.preload = 'metadata'
    el.onloadedmetadata = () => {
      resolve(Number.isFinite(el.duration) ? el.duration : null)
      URL.revokeObjectURL(el.src)
    }
    el.onerror = () => resolve(null)
    setTimeout(() => resolve(null), 5000) // some containers never report metadata
    el.src = URL.createObjectURL(file)
  })
}

/** Shows the media and resolves with its pixel size once it's known. */
function showMedia(kind, url, stage) {
  return new Promise((resolve, reject) => {
    if (kind === 'video') {
      // No native controls: they'd sit under the crop square. Play/pause is in the crop tools.
      const video = Object.assign(document.createElement('video'), { src: url, muted: true, loop: true, playsInline: true })
      video.onloadedmetadata = () => resolve({ el: video, width: video.videoWidth, height: video.videoHeight })
      video.onerror = () => reject(new Error("This video can't be previewed"))
      stage.append(video)
    } else {
      const img = Object.assign(document.createElement('img'), { src: url, alt: '' })
      img.onload = () => resolve({ el: img, width: img.naturalWidth, height: img.naturalHeight })
      img.onerror = () => reject(new Error("This image can't be previewed"))
      stage.append(img)
    }
  })
}

function syncCropVisibility() {
  const cropping = $('fit').value === 'cover'
  state.cropper?.setVisible(cropping)
  const reset = document.getElementById('crop-reset')
  if (reset) reset.hidden = !cropping
}
$('fit').addEventListener('change', syncCropVisibility)

async function setPicture(file) {
  const kind = kindOf(file)
  const preview = $('source-preview')
  state.cropper?.destroy()
  state.cropper = null
  state.trimmer?.destroy()
  state.trimmer = null
  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl)
  preview.replaceChildren()
  const url = (state.previewUrl = URL.createObjectURL(file))
  const stage = Object.assign(document.createElement('div'), { className: 'crop-stage' })
  const column = document.createElement('div')
  const tools = Object.assign(document.createElement('div'), { className: 'crop-tools' })
  column.append(stage, tools)
  preview.append(column)
  preview.hidden = false

  let media
  try {
    media = await showMedia(kind, url, stage)
  } catch (error) {
    $('drop-text').textContent = error.message
    return
  }
  state.cropper = createCropper(stage, media.el, media.width, media.height)

  let duration = null
  if (kind === 'video') {
    duration = await realDuration(media.el)
    const video = media.el
    video.loop = false // the trimmer loops inside the selection instead
    const play = Object.assign(document.createElement('button'), { type: 'button', textContent: '▶ Play selection' })
    play.onclick = () => (video.paused ? state.trimmer?.playRange() : video.pause())
    video.onplay = () => (play.textContent = '❚❚ Pause')
    video.onpause = () => (play.textContent = '▶ Play selection')
    tools.append(play)
    if (duration > 0) {
      const range = clampRange(0, Math.min(DEFAULT_SECONDS, duration), duration)
      state.trimmer = createTrimmer(column, video, {
        url,
        duration,
        ...range,
        onChange: (r) => {
          $('start').value = r.start.toFixed(2)
          $('length').value = r.length.toFixed(2)
          updateHints()
        },
      })
      $('start').value = range.start.toFixed(2)
      $('length').value = range.length.toFixed(2)
      video.currentTime = range.start
    }
  }
  const reset = Object.assign(document.createElement('button'), { type: 'button', id: 'crop-reset', textContent: 'Center the square' })
  reset.onclick = () => state.cropper.reset()
  tools.append(reset)
  syncCropVisibility()

  state.picture = { file, kind, duration, width: media.width, height: media.height }
  $('drop-text').textContent = `${file.name} (${(file.size / 1e6).toFixed(1)} MB)`
  $('start').disabled = kind !== 'video'
  if (kind !== 'video' && $('sound-source').value === 'picture') {
    $('sound-source').value = 'file'
    syncSoundSource()
  }
  $('sound-source').querySelector('[value=picture]').disabled = kind !== 'video'
  updateHints()
}

$('picture-file').addEventListener('change', (e) => e.target.files[0] && setPicture(e.target.files[0]))
const drop = $('drop')
drop.addEventListener('dragover', (e) => {
  e.preventDefault()
  drop.classList.add('over')
})
drop.addEventListener('dragleave', () => drop.classList.remove('over'))
drop.addEventListener('drop', (e) => {
  e.preventDefault()
  drop.classList.remove('over')
  const file = e.dataTransfer.files[0]
  if (file) setPicture(file)
})

// ---------- sound ----------

function syncSoundSource() {
  const fromFile = $('sound-source').value === 'file'
  $('sound-file-label').hidden = !fromFile
  $('sound-start-label').hidden = !fromFile
  updateHints()
}
$('sound-source').addEventListener('change', syncSoundSource)
$('sound-file').addEventListener('change', async (e) => {
  state.sound = e.target.files[0] ?? null
  if (state.sound && state.picture?.kind !== 'video') {
    const d = await mediaDuration(state.sound, 'audio')
    if (d) $('length').value = Math.min(DEFAULT_SECONDS, d).toFixed(2)
  }
  updateHints()
})
$('volume').addEventListener('input', () => ($('volume-out').textContent = `${Math.round($('volume').value * 100)}%`))

// ---------- hints and validation ----------

function updateHints() {
  const length = Number($('length').value)
  const hint = $('length-hint')
  const problems = []
  if (!state.picture) problems.push('Choose a picture.')
  if ($('sound-source').value === 'file' && !state.sound) problems.push('Choose an audio file.')
  if (!(length >= 0.5 && length <= 30)) problems.push('Length must be between 0.5 and 30 s.')
  const createHint = $('create-hint')
  createHint.textContent = problems.join(' ')
  createHint.classList.toggle('bad', !!state.picture)
  if (problems.length) {
    hint.textContent = ''
  } else if (length > RECOMMENDED_SECONDS) {
    hint.textContent = `Over ${RECOMMENDED_SECONDS} s: WhatsApp's own sound stickers stop at 10 s and some phones may cut the sound. Good for testing the limit.`
    hint.classList.remove('bad')
  } else {
    hint.textContent = ''
  }
  $('create').disabled = problems.length > 0
  for (const button of document.querySelectorAll('[data-length]')) {
    button.classList.toggle('active', Math.abs(Number(button.dataset.length) - length) < 0.005)
  }
}
// Typed values move the trim handles too (clamped to the video).
function syncTrimFromInputs() {
  const pic = state.picture
  if (state.trimmer && pic?.duration) {
    const r = clampRange(Number($('start').value) || 0, Number($('length').value) || 0, pic.duration)
    state.trimmer.set(r)
  }
  updateHints()
}
for (const id of ['length', 'start']) {
  $(id).addEventListener('input', updateHints)
  $(id).addEventListener('change', () => {
    syncTrimFromInputs()
    const r = state.trimmer?.get()
    if (r) {
      $('start').value = r.start.toFixed(2)
      $('length').value = r.length.toFixed(2)
    }
  })
}
for (const button of document.querySelectorAll('[data-length]')) {
  button.addEventListener('click', () => {
    $('length').value = button.dataset.length
    $('length').dispatchEvent(new Event('change'))
  })
}

// ---------- create ----------

const kb = (n) => `${(n / 1000).toFixed(0)} KB`

function addAttempt({ fps, quality, size, ms, fits, final }) {
  const row = document.createElement('tr')
  row.className = fits ? 'fits' : 'over'
  for (const text of [fps, quality, kb(size), ms ? `${(ms / 1000).toFixed(1)} s` : '', final ? (fits ? 'final ✓' : 'final, too big') : fits ? 'fits' : 'too big']) {
    const td = document.createElement('td')
    td.textContent = text
    row.append(td)
  }
  $('attempts').append(row)
}

$('create').addEventListener('click', async () => {
  const button = $('create')
  button.disabled = true
  $('progress-card').hidden = false
  $('result-card').hidden = true
  $('attempts').replaceChildren()
  const stage = $('stage')
  const started = performance.now()
  try {
    stage.textContent = 'Loading encoder (first time takes a few seconds)…'
    await loadFfmpeg()
    const pic = state.picture
    const duration = Number($('length').value)
    const start = pic.kind === 'image' ? 0 : Number($('start').value)
    const pictureBytes = new Uint8Array(await pic.file.arrayBuffer())

    stage.textContent = 'Encoding sound…'
    const fromFile = $('sound-source').value === 'file'
    const sound = await encodeSound({
      audioBytes: fromFile ? new Uint8Array(await state.sound.arrayBuffer()) : pictureBytes,
      start: fromFile ? Number($('sound-start').value) : start,
      duration,
      volume: Number($('volume').value),
    })

    const picture = await fitToBudget(
      {
        kind: pic.kind,
        pictureBytes,
        start,
        duration,
        fit: $('fit').value,
        crop: $('fit').value === 'cover' ? state.cropper?.get() : null,
        denoise: $('denoise').checked,
      },
      {
        budgetBytes: Number($('budget').value),
        maxFps: Number($('max-fps').value),
        onAttempt: addAttempt,
        onStage: (text) => (stage.textContent = `${text}…`),
      },
    )

    const emojis = [...new Intl.Segmenter().segment($('emoji').value.trim())].map((s) => s.segment).filter((s) => s.trim())
    const sticker = await finishSticker(picture.bytes, sound.bytes, {
      emojis: emojis.length ? emojis : ['🔊'],
      packName: $('pack-name').value,
      publisher: $('publisher').value,
    })
    state.result = {
      webp: sticker.bytes,
      ogg: sound.bytes,
      seconds: sound.seconds,
      fps: picture.fps,
      quality: picture.quality,
      emojis: sticker.meta.emojis,
      meta: sticker.meta,
    }
    stage.textContent = `Done in ${((performance.now() - started) / 1000).toFixed(1)} s.`
    showResult(sticker.info, sound)
  } catch (error) {
    console.error(error)
    stage.textContent = `Error: ${error.message}`
  } finally {
    button.disabled = false
  }
})

function showResult(info, sound) {
  const r = state.result
  const img = $('result-img')
  if (img.src) URL.revokeObjectURL(img.src)
  img.src = URL.createObjectURL(new Blob([r.webp], { type: 'image/webp' }))
  const audio = $('result-audio')
  if (audio.src) URL.revokeObjectURL(audio.src)
  audio.src = URL.createObjectURL(new Blob([r.ogg], { type: 'audio/ogg' }))
  const rows = [
    ['Frame rate', `${r.fps} fps`],
    ['Frames', `${info.frames} (${(info.durationMs / 1000).toFixed(2)} s)`],
    ['Quality', r.quality],
    ['Sticker size', `${kb(r.webp.length)} (${info.width}×${info.height})`],
    ['Sound', `${kb(r.ogg.length)}, ${sound.seconds.toFixed(2)} s, ${Math.round(sound.bitrate / 1000)} kbps Opus`],
  ]
  if (r.meta['sticker-pack-name']) rows.push(['Pack', r.meta['sticker-pack-name']])
  if (r.meta['sticker-pack-publisher']) rows.push(['Author', r.meta['sticker-pack-publisher']])
  $('stats').replaceChildren(
    ...rows.flatMap(([k, v]) => [Object.assign(document.createElement('dt'), { textContent: k }), Object.assign(document.createElement('dd'), { textContent: v })]),
  )
  $('send-status').textContent = ''
  $('result-card').hidden = false
  $('result-card').scrollIntoView({ behavior: 'smooth' })
}

$('play').addEventListener('click', () => {
  const img = $('result-img')
  const src = img.src
  img.src = ''
  img.src = src // restarts the animation in sync with the sound
  const audio = $('result-audio')
  audio.currentTime = 0
  audio.play()
})

function download(bytes, type, name) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([bytes], { type })), download: name })
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
$('download-webp').addEventListener('click', () => download(state.result.webp, 'image/webp', 'sound-sticker.webp'))
$('download-ogg').addEventListener('click', () => download(state.result.ogg, 'audio/ogg', 'sound-sticker.ogg'))

// ---------- WhatsApp Web ----------

function toBase64(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

async function whatsappTab() {
  if (!isExtension) return null
  const tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' })
  return tabs[0] ?? null
}

async function askWhatsApp(request) {
  const tab = await whatsappTab()
  if (!tab) throw new Error('Open web.whatsapp.com in a tab first')
  try {
    const reply = await chrome.tabs.sendMessage(tab.id, { tag: TAG, request })
    if (!reply?.ok) throw new Error(reply?.error ?? 'No reply from WhatsApp Web')
    return reply.result
  } catch (error) {
    if (/Receiving end does not exist/.test(error.message)) throw new Error('Reload the WhatsApp Web tab (it was open before the extension loaded)')
    throw error
  }
}

async function refreshStatus() {
  const pill = $('wa-status')
  try {
    const status = await askWhatsApp({ type: 'status' })
    if (!status.ready) {
      pill.textContent = status.missing.includes('loader') ? 'WhatsApp Web is loading…' : `WhatsApp Web changed (${status.missing.length} modules missing)`
      pill.className = 'pill bad'
    } else {
      pill.textContent = status.chat ? `WhatsApp ready · open chat: ${status.chat}` : 'WhatsApp ready · no chat open'
      pill.className = 'pill ok'
    }
  } catch (error) {
    pill.textContent = isExtension ? error.message : 'Preview mode (not running as the extension)'
    pill.className = 'pill bad'
  }
}
refreshStatus()
setInterval(refreshStatus, 4000)

async function send(toOwnChat) {
  const status = $('send-status')
  const r = state.result
  for (const b of [$('send-own'), $('send-open')]) b.disabled = true
  status.classList.remove('bad')
  status.textContent = 'Uploading sound and sending…'
  try {
    const result = await askWhatsApp({
      type: 'send',
      toOwnChat,
      webp: toBase64(r.webp),
      audio: toBase64(r.ogg),
      seconds: r.seconds,
      side: SIDE,
      emojis: r.emojis,
    })
    status.textContent =
      result.ack === 'sent'
        ? `Sent to ${result.chat}. Check that it plays on your phone and note the size and length that worked.`
        : `Sent to ${result.chat}; the server hasn't confirmed yet.`
  } catch (error) {
    status.textContent = error.message
    status.classList.add('bad')
  } finally {
    for (const b of [$('send-own'), $('send-open')]) b.disabled = false
  }
}
$('send-own').addEventListener('click', () => send(true))
$('send-open').addEventListener('click', () => send(false))

// Pack name and author are remembered between visits (per-browser convenience only).
for (const id of ['pack-name', 'publisher']) {
  const el = $(id)
  try {
    el.value = localStorage.getItem(`sss:${id}`) ?? ''
  } catch {
    // storage blocked; start empty
  }
  el.addEventListener('input', () => {
    try {
      localStorage.setItem(`sss:${id}`, el.value)
    } catch {
      // ignore
    }
  })
}

syncSoundSource()
