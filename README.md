# Sound Sticker Studio

A Chrome extension (Manifest V3) that turns a video, GIF or image plus a sound into a WhatsApp **sound sticker**
(an animated sticker that plays audio when tapped) and sends it from WhatsApp Web.

## Why it's smoother than other sound-sticker tools

Other tools encode every frame as its own full WebP image, so a 500 KB budget runs out fast and they drop to low fps
or short clips. This extension encodes with libwebp's animation encoder (`libwebp_anim` in ffmpeg.wasm), which stores
only the part of each frame that changed. The encoder then:

1. starts at the highest fps you allow (30 by default),
2. searches for the highest quality that fits the size budget (log-size interpolation, about 3–5 fast passes),
3. does a final pass with libwebp's slower, smaller method,
4. drops fps only when quality would fall below 30.

First test: a 7.5 s, 30 fps, 512×512 sticker came out at quality 80 and 438 KB, under the 500 KB limit.

## Install (developer mode)

```powershell
npm install
```

`npm install` copies ffmpeg.wasm into `extension/vendor/`. Then open `chrome://extensions`, turn on Developer mode,
click **Load unpacked** and choose the `extension` folder. Reload any WhatsApp Web tab that was already open.

Click the toolbar icon to open the studio. The badge in its header shows whether WhatsApp Web is ready and which chat
is open.

## Finding the real limits

WhatsApp hasn't published limits for sound stickers. Use **Send to "Message yourself"** and check each sticker on a phone:

| Test | Settings | Check |
|---|---|---|
| Size | same 8 s clip at 500 KB, 1 MB, 1.5 MB, 2 MB budgets | Does it send? Does it animate on Android and iPhone? |
| Length | 10 s, 15 s, 20 s, 30 s at 1 MB | Does the sound play to the end? Does the animation keep looping? |
| fps | 30 vs 20 at the same budget | Does it look smoother, or just blurrier? |

Write down the largest settings that work everywhere and make them the defaults in `editor.html`.

## Layout

- `extension/editor/`: studio page (`editor.js`), encoder (`encoder.js`), WebP/Ogg byte helpers (`formats.js`)
- `extension/whatsapp/page.js`: runs inside WhatsApp Web, uploads the sound and sends the sticker through WhatsApp's internal modules
- `extension/whatsapp/bridge.js`: relays messages between the studio tab and `page.js`
- `scripts/serve.mjs`: serves `extension/` at http://127.0.0.1:5178 to try the encoder without installing (sending needs the real extension)
- `tests/`: `npm test`

## Caveats

- This relies on WhatsApp Web internals. Module names change; the header badge says when modules are missing.
- This is an unofficial client feature. Test on an account you're willing to risk.

## Sharing a build

`npm install` copies ffmpeg.wasm into `extension/vendor/`. Zip the whole `extension` folder, including `vendor/` and `licenses/`. The licenses folder must stay in the zip: the bundled FFmpeg core is GPL-2.0-or-later, and the GPL requires its license text and a pointer to its source to travel with it.

## Credits

- WhatsApp Web sending (`extension/whatsapp/page.js`) is adapted from [sound-sticker-maker](https://github.com/haythamasalama/sound-sticker-maker) by Haytham A. Salama, MIT License.
- Encoding uses [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) by Jerome Wu (MIT) and its FFmpeg core build (GPL-2.0-or-later), with libwebp and libopus.
- Full notices: [`extension/licenses/THIRD_PARTY_NOTICES.txt`](extension/licenses/THIRD_PARTY_NOTICES.txt).

Not affiliated with, endorsed by or sponsored by WhatsApp or Meta. WhatsApp is a trademark of WhatsApp LLC.

## License

[MIT](LICENSE) © 2026 Youssef El Abassi. The bundled FFmpeg core keeps its own GPL-2.0-or-later license.
