import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const mediaRoot = join(root, '.media')
const width = 320
const height = 180
const fps = 50
const duration = 204
const insertion = 12
const adDuration = 15

// Each number is a five-row bitmap. This works on machines without fonts or libfreetype.
const digits: Record<string, number[]> = {
  '0': [7, 5, 5, 5, 7],
  '1': [2, 6, 2, 2, 7],
  '2': [7, 1, 7, 4, 7],
  '3': [7, 1, 7, 1, 7],
  '4': [5, 5, 7, 1, 1],
  '5': [7, 4, 7, 1, 7],
  '6': [7, 4, 7, 5, 7],
  '7': [7, 1, 1, 1, 1],
  '8': [7, 5, 7, 5, 7],
  '9': [7, 5, 7, 1, 7],
  ':': [0, 2, 0, 2, 0],
  '.': [0, 0, 0, 0, 2],
}

function renderFrame(elapsed: number, ad: boolean) {
  const data = Buffer.allocUnsafe(width * height * 4)
  const pixels = new Uint32Array(data.buffer, data.byteOffset, width * height)
  // BGRA pixels, with a pulse on each second and a moving subsecond marker.
  const accent = ad ? 0xffffac75 : 0xff68ebc3
  pixels.fill(ad ? 0xff5b2f20 : 0xff142b37)
  function rect(x: number, y: number, w: number, h: number, color: number) {
    for (let row = y; row < y + h; ++row) {
      const start = row * width + x
      pixels.fill(color, start, start + w)
    }
  }

  const ms = elapsed % 1000
  const two = (n: number) => String(Math.floor(n)).padStart(2, '0')
  const stamp =
    two(elapsed / 60000) + ':' + two((elapsed / 1000) % 60) + '.' + String(ms).padStart(3, '0')
  for (const [i, char] of [...stamp].entries()) {
    digits[char]?.forEach((mask, y) => {
      for (let x = 0; x < 3; ++x) {
        if (mask & (4 >> x)) rect(20 + (i * 4 + x) * 8, 60 + y * 8, 8, 8, 0xfffafdfd)
      }
    })
  }
  rect(20, 120, 280, 3, 0xff578090)
  rect(20 + Math.floor(ms * 0.28), 116, 6, 11, accent)
  if (ms < 100) rect(20, 32, 280, 4, accent)
  return data
}

function* frames(ssai: boolean) {
  const count = (duration + (ssai ? adDuration : 0)) * fps
  for (let frame = 0; frame < count; ++frame) {
    const inserted = ssai && frame >= insertion * fps
    const ad = inserted && frame < (insertion + adDuration) * fps
    const elapsedFrames = frame - (inserted ? (ad ? insertion : adDuration) * fps : 0)
    yield renderFrame(elapsedFrames * (1000 / fps), ad)
  }
}

async function ffmpeg(cwd: string, args: string[], input?: Iterable<Buffer>) {
  const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    cwd,
    stdio: ['pipe', 'ignore', 'inherit'],
  })
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error('ffmpeg exited with ' + code)),
    )
  })
  if (!input) child.stdin.end()
  await Promise.all([done, input && pipeline(Readable.from(input), child.stdin)])
}

function movie(dir: string, ssai: boolean) {
  const seconds = duration + (ssai ? adDuration : 0)
  // One short, low-volume decaying click at the start of each second.
  const click =
    "aevalsrc='if(lt(mod(t,1),0.03),0.18*sin(2*PI*1200*t)*(1-mod(t,1)/0.03),0)':s=48000:d="
  return ffmpeg(
    dir,
    [
      '-f',
      'rawvideo',
      '-pix_fmt',
      'bgra',
      '-s',
      width + 'x' + height,
      '-r',
      String(fps),
      '-i',
      'pipe:0',
      '-f',
      'lavfi',
      '-i',
      click + seconds,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-g',
      String(4 * fps),
      '-sc_threshold',
      '0',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      '-movflags',
      '+faststart',
      ssai ? 'stitched.mp4' : 'movie.mp4',
    ],
    frames(ssai),
  )
}

export async function ensureMedia() {
  const target = join(mediaRoot, 'media')
  if (existsSync(target)) return
  console.log('Generating local movie, 1 Hz clicks, stitched ad and HLS segments with ffmpeg…')
  await mkdir(mediaRoot, { recursive: true })
  const temp = await mkdtemp(join(mediaRoot, '.render-'))
  try {
    await movie(temp, false)
    await movie(temp, true)
    await ffmpeg(temp, [
      '-ss',
      String(insertion),
      '-i',
      'stitched.mp4',
      '-t',
      String(adDuration),
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      'ad.mp4',
    ])
    await ffmpeg(temp, [
      '-i',
      'movie.mp4',
      '-c',
      'copy',
      '-f',
      'hls',
      '-hls_time',
      '4',
      '-hls_segment_type',
      'fmp4',
      '-hls_playlist_type',
      'vod',
      '-hls_flags',
      'independent_segments',
      'movie.m3u8',
    ])
    if (!existsSync(target)) await rename(temp, target)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await ensureMedia()
