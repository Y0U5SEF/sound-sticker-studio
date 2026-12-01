// Runs in WhatsApp Web's own page (world: MAIN) so it can reach WhatsApp's internal modules.
// WhatsApp has no public API for sound stickers: this uploads the sound and sends the sticker the way
// WhatsApp's own sticker editor does. Module names change between WhatsApp releases; `status`
// reports which ones are missing so the studio can say so instead of failing silently.
//
// The module calls below are adapted from sound-sticker-maker by Haytham A. Salama (MIT License,
// https://github.com/haythamasalama/sound-sticker-maker, apps/extension/src/page/whatsapp.ts).
;(() => {
  if (window.__soundStickerStudio) return
  window.__soundStickerStudio = true

  const TAG = 'sound-sticker-studio'
  const SOUND_FLAGS = [
    'sound_stickers_consumption_enabled',
    'sound_stickers_creation_enabled',
    'sound_stickers_audio_playing_enabled',
  ]
  const REQUIRED = [
    'WAWebChatCollection',
    'WAWebMediaPrep',
    'WAWebMediaOpaqueData',
    'WAWebUploadManager',
    'WAWebMmsMediaTypes',
    'WAWebABProps',
    'WAWebUserPrefsMeUser',
    'WAWebFindChatAction',
    'WAWebSendMsgResultAction',
  ]

  const loaderReady = () => typeof window.require === 'function' && typeof window.__d === 'function'

  function ns(name) {
    if (typeof window.importNamespace === 'function') {
      try {
        const module = window.importNamespace(name)
        if (module) return module
      } catch {
        // fall back to require
      }
    }
    return window.require(name)
  }

  function def(name) {
    const module = ns(name)
    return module && module.default !== undefined ? module.default : module
  }

  function missingModules() {
    if (!loaderReady()) return ['loader']
    return REQUIRED.filter((name) => {
      try {
        return !ns(name)
      } catch {
        return true
      }
    })
  }

  // Sound stickers reach accounts gradually. Turning the flags on in this tab lets it send them;
  // the recipient's app decides on its own whether it plays the sound.
  let flagsForced = false
  function enableSoundStickers() {
    if (flagsForced) return
    try {
      const props = ns('WAWebABProps')
      const original = props.getABPropConfigValue
      props.getABPropConfigValue = function (name, ...rest) {
        if (SOUND_FLAGS.includes(name)) return true
        return original.call(this, name, ...rest)
      }
    } catch {
      // older builds gate through the module below only
    }
    try {
      const gating = ns('WAWebSoundStickerGating')
      gating.isSoundStickerConsumptionEnabled = () => true
      gating.isSoundStickerCreationEnabled = () => true
      gating.isSoundStickerPlaybackEnabled = () => true
    } catch {
      // not present in every build
    }
    flagsForced = true
  }

  const activeChat = () => ns('WAWebChatCollection').ChatCollection.getActive() ?? null

  function chatName(chat) {
    if (!chat) return null
    return chat.formattedTitle || chat.name || chat.contact?.name || chat.contact?.pushname || chat.id?.user || 'chat'
  }

  async function ownChat() {
    const me = ns('WAWebUserPrefsMeUser')
    const chats = ns('WAWebChatCollection').ChatCollection
    let firstWid = null
    for (const getter of ['getMaybeMePnUser', 'getMeUserOrThrow', 'getMaybeMeLidUser']) {
      try {
        const wid = me[getter]?.()
        if (!wid) continue
        firstWid ??= wid
        const chat = chats.get(wid) ?? chats.get(String(wid._serialized ?? wid))
        if (chat) return chat
      } catch {
        // try the next getter
      }
    }
    if (!firstWid) throw new Error("Couldn't find your own chat (Message yourself)")
    const result = await ns('WAWebFindChatAction').findOrCreateLatestChat(firstWid, 'forwardSelectedModals')
    return result?.chat ?? result
  }

  function toBase64(value) {
    if (value == null) return undefined
    if (typeof value === 'string') return value
    const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer)
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary)
  }

  async function sha256(bytes) {
    return toBase64(await crypto.subtle.digest('SHA-256', bytes))
  }

  const silentQpl = new Proxy({}, { get: () => () => undefined })

  async function uploadSound(audio, seconds, chat) {
    const types = ns('WAWebMmsMediaTypes').MEDIA_TYPES
    let uploadOrigin = 1
    try {
      uploadOrigin = def('WAWebMediaGetUploadOriginForChat')(chat)
    } catch {
      // default origin
    }
    const params = {
      blob: audio,
      type: types.AUDIO,
      signal: new AbortController().signal,
      uploadQpl: silentQpl,
      uploadOrigin,
      fileOrigin: undefined,
      userUploadAttemptCount: 0,
      forwardedFromWeb: false,
      isViewOnce: false,
      isHdPhoto: false,
    }
    let result
    try {
      try {
        const metrics = def('WAWebCreateMediaUploadMetrics')(params)
        result = await def('WAWebUploadManagerMainThread').encryptAndUpload(params, metrics)
      } catch {
        result = await def('WAWebUploadManager').encryptAndUpload(params)
      }
    } catch (cause) {
      throw new Error(`Sound upload failed: ${cause?.message ?? cause}`)
    }
    const bytes = new Uint8Array(await audio.arrayBuffer())
    const stickerAudio = {
      deprecatedMms3Url: result.url || undefined,
      directPath: result.directPath,
      mediaKey: toBase64(result.mediaKey),
      mediaKeyTimestamp: result.mediaKeyTimestamp,
      filehash: await sha256(bytes),
      encFilehash: toBase64(result.encFilehash),
      size: bytes.length,
      mimetype: 'audio/ogg; codecs=opus',
      // Whole seconds: WhatsApp fails the whole send on a fraction.
      duration: Math.max(1, Math.round(seconds)),
    }
    let complete
    try {
      complete = ns('WAWebSoundStickerUtils').isCompleteStickerAudio(stickerAudio) === true
    } catch {
      complete = Boolean(stickerAudio.directPath && stickerAudio.mediaKey)
    }
    if (!complete) throw new Error('WhatsApp did not accept the uploaded sound')
    return stickerAudio
  }

  async function sendSticker(chat, webp, side, stickerAudio, emojis) {
    const opaque = await def('WAWebMediaOpaqueData').createFromData(webp, 'image/webp')
    const MediaPrep = def('WAWebMediaPrep')
    const prep = new MediaPrep(
      'sticker',
      Promise.resolve({
        type: 'sticker',
        mediaBlob: opaque,
        mimetype: 'image/webp',
        size: webp.size,
        fullWidth: side,
        fullHeight: side,
        isAnimated: true,
        emojis,
      }),
    )
    const options = stickerAudio ? { stickerAudio } : {}
    const result = await prep.sendToChat({ chat, options })
    const ok = ns('WAWebSendMsgResultAction').SendMsgResult.OK
    if (result?.messageSendResult !== ok) throw new Error(`WhatsApp refused the sticker: ${result?.messageSendResult ?? 'no result'}`)
    return result.msg
  }

  async function waitForServer(message, timeoutMs = 30000) {
    let sent = 1
    try {
      sent = ns('WAWebAck').ACK.SENT
    } catch {
      // assume 1
    }
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      if (message.ack >= sent) return 'sent'
      if (message.ack < 0) throw new Error(`WhatsApp rejected the message (ack ${message.ack})`)
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    return 'pending'
  }

  function fromBase64(text, type) {
    const binary = atob(text)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return new Blob([bytes], { type })
  }

  async function handle(request) {
    if (request.type === 'status') {
      const missing = missingModules()
      let chat = null
      if (!missing.length) {
        try {
          chat = chatName(activeChat())
        } catch {
          // no chat open
        }
      }
      return { ready: missing.length === 0, missing, chat }
    }
    if (request.type === 'send') {
      const missing = missingModules()
      if (missing.length) throw new Error(`WhatsApp Web changed; missing modules: ${missing.join(', ')}`)
      enableSoundStickers()
      const chat = request.toOwnChat ? await ownChat() : activeChat()
      if (!chat) throw new Error('Open a chat in WhatsApp Web first')
      const webp = fromBase64(request.webp, 'image/webp')
      const audio = request.audio ? fromBase64(request.audio, 'audio/ogg; codecs=opus') : null
      const stickerAudio = audio ? await uploadSound(audio, request.seconds, chat) : null
      const message = await sendSticker(chat, webp, request.side, stickerAudio, request.emojis?.length ? request.emojis : ['🔊'])
      const ack = await waitForServer(message)
      return { chat: chatName(chat), ack }
    }
    throw new Error(`Unknown request ${request.type}`)
  }

  window.addEventListener('message', async (event) => {
    if (event.source !== window || event.data?.tag !== TAG || event.data.direction !== 'to-page') return
    const { id, request } = event.data
    let reply
    try {
      reply = { ok: true, result: await handle(request) }
    } catch (error) {
      reply = { ok: false, error: String(error?.message ?? error) }
    }
    window.postMessage({ tag: TAG, direction: 'to-bridge', id, ...reply }, window.location.origin)
  })
})()
