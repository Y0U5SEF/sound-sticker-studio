// Trim timeline under the video preview: a filmstrip, an in handle, an out handle and a playhead.
// The selected range is what both the picture and the sound are cut to, so they always match.

export const MIN_LENGTH = 0.5
export const MAX_LENGTH = 30
const STEP = 1 / 100 // times are kept to 10 ms, finer than one frame at 30 fps

const round = (t) => Math.round(t / STEP) * STEP

/** Clamps a range to the video and to the allowed sticker length, moving `start` before shrinking. */
export function clampRange(start, length, duration, maxLength = MAX_LENGTH) {
  length = Math.min(Math.max(MIN_LENGTH, length), maxLength, duration)
  start = Math.min(Math.max(0, start), Math.max(0, duration - length))
  return { start: round(start), length: round(length) }
}

/** Chrome reports Infinity for some WebM files (e.g. MediaRecorder output) until it has seeked to the end. */
export function realDuration(video) {
  if (Number.isFinite(video.duration)) return Promise.resolve(video.duration)
  return new Promise((resolve) => {
    const done = () => {
      if (!Number.isFinite(video.duration)) return
      video.removeEventListener('durationchange', done)
      video.currentTime = 0
      resolve(video.duration)
    }
    video.addEventListener('durationchange', done)
    video.currentTime = 1e101
    setTimeout(() => resolve(Number.isFinite(video.duration) ? video.duration : 0), 5000)
  })
}

async function drawFilmstrip(canvas, url, duration) {
  const probe = Object.assign(document.createElement('video'), { src: url, muted: true, preload: 'auto' })
  await new Promise((resolve, reject) => {
    probe.onloadeddata = resolve
    probe.onerror = reject
  })
  const ratio = window.devicePixelRatio || 1
  canvas.width = canvas.clientWidth * ratio
  canvas.height = canvas.clientHeight * ratio
  const g = canvas.getContext('2d')
  const thumbW = (canvas.height * probe.videoWidth) / probe.videoHeight
  const count = Math.max(1, Math.ceil(canvas.width / thumbW))
  for (let i = 0; i < count; i++) {
    const t = Math.min(duration - 0.05, ((i + 0.5) / count) * duration)
    await new Promise((resolve) => {
      probe.onseeked = resolve
      probe.currentTime = Math.max(0, t)
      setTimeout(resolve, 1500)
    })
    // Cover-fit each thumbnail into its slot.
    const slotW = canvas.width / count
    const scale = Math.max(slotW / probe.videoWidth, canvas.height / probe.videoHeight)
    const w = probe.videoWidth * scale
    const h = probe.videoHeight * scale
    g.save()
    g.beginPath()
    g.rect(i * slotW, 0, slotW, canvas.height)
    g.clip()
    g.drawImage(probe, i * slotW + (slotW - w) / 2, (canvas.height - h) / 2, w, h)
    g.restore()
  }
  probe.removeAttribute('src')
  probe.load()
}

/**
 * @param {HTMLElement} container where the timeline goes
 * @param {HTMLVideoElement} video the preview player (seeked while dragging so you see the cut frame)
 * @param {object} options { url, duration, start, length, onChange(range) }
 */
export function createTrimmer(container, video, { url, duration, start, length, onChange }) {
  let range = clampRange(start, length, duration)

  const root = Object.assign(document.createElement('div'), { className: 'trim' })
  root.innerHTML = `
    <div class="trim-track">
      <canvas class="trim-strip"></canvas>
      <div class="trim-shade trim-shade-left"></div>
      <div class="trim-shade trim-shade-right"></div>
      <div class="trim-sel" title="Drag to move the selection">
        <div class="trim-handle" data-side="in" title="Drag to set the start"></div>
        <div class="trim-handle" data-side="out" title="Drag to set the end"></div>
      </div>
      <div class="trim-playhead"></div>
    </div>
    <div class="trim-readout"></div>`
  container.append(root)
  const track = root.querySelector('.trim-track')
  const sel = root.querySelector('.trim-sel')
  const [shadeL, shadeR] = root.querySelectorAll('.trim-shade')
  const playhead = root.querySelector('.trim-playhead')
  const readout = root.querySelector('.trim-readout')

  const pct = (t) => `${(t / duration) * 100}%`
  const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`

  function render() {
    const end = range.start + range.length
    sel.style.left = pct(range.start)
    sel.style.width = pct(range.length)
    shadeL.style.width = pct(range.start)
    shadeR.style.left = pct(end)
    readout.textContent = `${fmt(range.start)} → ${fmt(end)}  ·  ${range.length.toFixed(2)} s`
  }

  function set(next, { notify = true } = {}) {
    range = clampRange(next.start, next.length, duration)
    render()
    if (notify) onChange?.({ ...range })
  }

  const timeAt = (clientX) => {
    const box = track.getBoundingClientRect()
    return (Math.min(Math.max(clientX - box.left, 0), box.width) / box.width) * duration
  }

  let drag = null
  track.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    track.setPointerCapture(e.pointerId)
    const side = e.target.dataset?.side
    const onSelection = e.target === sel || sel.contains(e.target)
    drag = { side: side ?? (onSelection ? 'move' : 'seek'), t0: timeAt(e.clientX), start: { ...range } }
    video.pause()
    if (drag.side === 'seek') video.currentTime = drag.t0
  })
  track.addEventListener('pointermove', (e) => {
    if (!drag) return
    const t = timeAt(e.clientX)
    const s = drag.start
    const end = s.start + s.length
    if (drag.side === 'in') {
      // The end stays put while the start moves.
      const start = Math.min(Math.max(t, end - MAX_LENGTH), end - MIN_LENGTH)
      set({ start, length: end - start })
      video.currentTime = range.start
    } else if (drag.side === 'out') {
      set({ start: s.start, length: t - s.start })
      video.currentTime = Math.max(0, range.start + range.length - 0.02)
    } else if (drag.side === 'move') {
      set({ start: s.start + (t - drag.t0), length: s.length })
      video.currentTime = range.start
    } else {
      video.currentTime = t
    }
  })
  const end = () => (drag = null)
  track.addEventListener('pointerup', end)
  track.addEventListener('pointercancel', end)

  // Playhead follows the video every frame, and playback loops inside the selection.
  let raf = 0
  const tick = () => {
    playhead.style.left = pct(video.currentTime)
    if (!video.paused && video.currentTime >= range.start + range.length) video.currentTime = range.start
    raf = requestAnimationFrame(tick)
  }
  tick()

  render()
  drawFilmstrip(root.querySelector('.trim-strip'), url, duration).catch(() => {})

  return {
    get: () => ({ ...range }),
    set(next) {
      set(next, { notify: false })
      if (video.paused) video.currentTime = range.start // show the new first frame
    },
    /** Plays the selected range from its start, with sound. */
    playRange() {
      video.muted = false
      video.currentTime = range.start
      return video.play()
    },
    destroy() {
      cancelAnimationFrame(raf)
      root.remove()
    },
  }
}
