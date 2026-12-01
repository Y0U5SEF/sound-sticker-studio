// Isolated-world content script: relays requests from the studio tab to page.js (which runs in
// WhatsApp's own page world) and the replies back.
;(() => {
  const TAG = 'sound-sticker-studio'
  const pending = new Map()
  let nextId = 1

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.tag !== TAG || event.data.direction !== 'to-bridge') return
    const resolve = pending.get(event.data.id)
    if (!resolve) return
    pending.delete(event.data.id)
    resolve(event.data)
  })

  function toPage(request, timeoutMs) {
    return new Promise((resolve) => {
      const id = nextId++
      const timer = setTimeout(() => {
        pending.delete(id)
        resolve({ ok: false, error: 'WhatsApp Web did not answer. Reload the WhatsApp tab and try again.' })
      }, timeoutMs)
      pending.set(id, (reply) => {
        clearTimeout(timer)
        resolve(reply)
      })
      window.postMessage({ tag: TAG, direction: 'to-page', id, request }, window.location.origin)
    })
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.tag !== TAG || sender.id !== chrome.runtime.id) return
    toPage(message.request, message.request.type === 'send' ? 120000 : 5000).then(sendResponse)
    return true // async response
  })
})()
