// A draggable, resizable square over the preview. The crop is kept in source pixels, so it stays right
// when the preview is resized, and is what ffmpeg's crop filter gets.

const MIN_SIDE = 32

/** Largest centered square: the default crop. */
export function centeredSquare(width, height) {
  const size = Math.min(width, height)
  return { x: Math.round((width - size) / 2), y: Math.round((height - size) / 2), size }
}

/** Keeps a square inside the source and at least MIN_SIDE wide, rounded to even pixels for yuv420. */
export function clampSquare({ x, y, size }, width, height) {
  size = Math.max(Math.min(MIN_SIDE, width, height), Math.min(size, width, height))
  x = Math.min(Math.max(0, x), width - size)
  y = Math.min(Math.max(0, y), height - size)
  const even = (n) => Math.floor(n / 2) * 2
  return { x: even(x), y: even(y), size: Math.max(2, even(size)) }
}

/**
 * @param {HTMLElement} stage   wrapper around the media element (position: relative)
 * @param {HTMLElement} media   the <video> or <img> being shown
 * @param {number} width        source width in pixels
 * @param {number} height       source height in pixels
 */
export function createCropper(stage, media, width, height, onChange) {
  let crop = centeredSquare(width, height)
  const box = document.createElement('div')
  box.className = 'crop-box'
  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const handle = document.createElement('div')
    handle.className = 'crop-handle'
    handle.dataset.corner = corner
    box.append(handle)
  }
  stage.append(box)

  const scale = () => media.clientWidth / width // display px per source px

  function render() {
    const s = scale()
    Object.assign(box.style, {
      left: `${crop.x * s}px`,
      top: `${crop.y * s}px`,
      width: `${crop.size * s}px`,
      height: `${crop.size * s}px`,
    })
  }

  function set(next) {
    crop = clampSquare(next, width, height)
    render()
    onChange?.(crop)
  }

  let drag = null
  box.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    box.setPointerCapture(e.pointerId)
    drag = { corner: e.target.dataset.corner ?? null, startX: e.clientX, startY: e.clientY, start: { ...crop } }
  })
  box.addEventListener('pointermove', (e) => {
    if (!drag) return
    const s = scale()
    const dx = (e.clientX - drag.startX) / s
    const dy = (e.clientY - drag.startY) / s
    const c = drag.start
    if (!drag.corner) return set({ ...c, x: c.x + dx, y: c.y + dy })
    // Resize around the opposite corner, which stays put.
    const west = drag.corner.includes('w')
    const north = drag.corner.includes('n')
    const grow = Math.max(west ? -dx : dx, north ? -dy : dy)
    const anchorX = west ? c.x + c.size : c.x
    const anchorY = north ? c.y + c.size : c.y
    // Largest size that still fits between the anchor and the edges it grows toward.
    const room = Math.min(west ? anchorX : width - anchorX, north ? anchorY : height - anchorY)
    const size = Math.max(MIN_SIDE, Math.min(room, c.size + grow))
    set({ x: west ? anchorX - size : anchorX, y: north ? anchorY - size : anchorY, size })
  })
  const end = () => (drag = null)
  box.addEventListener('pointerup', end)
  box.addEventListener('pointercancel', end)

  const observer = new ResizeObserver(render)
  observer.observe(media)
  render()

  return {
    get: () => ({ ...crop }),
    reset: () => set(centeredSquare(width, height)),
    setVisible: (visible) => (box.hidden = !visible),
    destroy: () => {
      observer.disconnect()
      box.remove()
    },
  }
}
