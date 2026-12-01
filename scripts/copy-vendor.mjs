// Copies ffmpeg.wasm into the extension folder. MV3 extensions can't load code from a CDN,
// so the worker, the core and the 32 MB wasm binary ship inside the extension.
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const vendor = join(root, 'extension', 'vendor')

rmSync(vendor, { recursive: true, force: true })
mkdirSync(join(vendor, 'ffmpeg'), { recursive: true })
mkdirSync(join(vendor, 'core'), { recursive: true })

cpSync(join(root, 'node_modules/@ffmpeg/ffmpeg/dist/esm'), join(vendor, 'ffmpeg'), {
  recursive: true,
  filter: (src) => !src.endsWith('.d.ts') && !src.endsWith('.d.mts'),
})
for (const file of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) {
  cpSync(join(root, 'node_modules/@ffmpeg/core/dist/esm', file), join(vendor, 'core', file))
}
console.log('ffmpeg.wasm copied to extension/vendor')
