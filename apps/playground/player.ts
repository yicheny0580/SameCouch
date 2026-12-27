export {}

const setups = [
  [
    'basic',
    'Basic player',
    'Share the clock with a friend. Seek or pause in either browser to check synchronization.',
  ],
  [
    'iframe-host',
    'Embedded player',
    'The video lives on a separate hostname and port. Try granting the player access and replacing the frame.',
  ],
  [
    'shadow-dom',
    'Shadow DOM',
    'This video lives inside a shadow root. Try replacing it without navigating.',
  ],
  [
    'late',
    'Late player',
    'Tiny and hidden videos appear first. The main player arrives two seconds later.',
  ],
  [
    'ads',
    'Ad breaks',
    'Trigger a 15-second interruption. Amber marks the ad. Check whether your friend resumes at the right frame.',
  ],
  [
    'hls',
    'HLS stream',
    'Segments and keyframes are four seconds apart. Stop loading while playing and let the real buffer run out.',
  ],
  [
    'strict-csp',
    'Strict CSP',
    'The page restricts connections to its own origin. The extension should still connect to the room.',
  ],
  [
    'spa',
    'Episodes',
    'Switch lines or move to the next episode without a document reload. Use Back to revisit the previous episode.',
  ],
] as const

function element(selector: string) {
  const node = document.querySelector<HTMLElement>(selector)
  if (!node) throw new Error('Missing fixture element ' + selector)
  return node
}

const route = location.pathname.split('/')[1]
const embedded = route === 'iframe-player'
const setup = setups.find(([path]) => path === route) ?? setups[0]
const stage = element('#stage')
const notice = element('#notice')
const state = element('#state')
const time = element('#time')
const rate = element('#rate')
const buffer = element('#buffer')
if (embedded) document.body.classList.add('embedded')
element('#origin').textContent = location.host
element('h1').textContent = setup[1]
element('#description').textContent = setup[2]
document.title = setup[1] + ' · SameCouch'
setups.forEach(([path, name], i) => {
  const link = document.createElement('a')
  link.href = '/' + path
  link.textContent = name
  link.dataset.index = String(i + 1).padStart(2, '0')
  if (setup[0] === path) link.setAttribute('aria-current', 'page')
  element('nav').append(link)
})

function button(id: string, text: string, action: () => void, parent = '#scenarios') {
  const control = document.createElement('button')
  control.textContent = text
  control.dataset.testid = id
  control.addEventListener('click', action)
  element(parent).append(control)
  return control
}

function play(video: HTMLVideoElement) {
  video.play().catch((error: unknown) => {
    notice.textContent = error instanceof Error ? error.message : 'Press Play to start.'
  })
}

function makeVideo(id: string) {
  const video = document.createElement('video')
  video.id = id
  video.controls = true
  video.playsInline = true
  video.preload = 'auto'
  return video
}

function showFrame() {
  const host = location.hostname === 'localhost' ? '127.0.0.1' : 'localhost'
  const frame = document.createElement('iframe')
  frame.src = 'http://' + host + ':4101/iframe-player'
  frame.title = 'Cross-origin player'
  stage.replaceChildren(frame)
  state.textContent = new URL(frame.src).host
}

const source = '/media/movie.mp4'
let video = makeVideo('movie')
if (route === 'iframe-host') {
  showFrame()
  button('replace-frame', 'Replace frame', showFrame)
} else {
  let container: HTMLElement | ShadowRoot = stage
  if (route === 'shadow-dom') {
    const host = document.createElement('div')
    stage.append(host)
    container = host.attachShadow({ mode: 'open' })
  }
  if (route === 'late') {
    for (const id of ['tiny', 'hidden']) {
      const preview = makeVideo(id)
      preview.src = '/media/ad.mp4'
      preview.style.cssText =
        id === 'tiny' ? 'position:absolute;width:1px;height:1px' : 'display:none'
      stage.append(preview)
    }
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  video.style.cssText = 'width:100%;height:100%;display:block'
  container.append(video)
  if (route === 'hls') await hls()
  else if (route === 'spa') episodes()
  else video.src = source
  if (route === 'ads') ads()
  if (route === 'shadow-dom' || route === 'basic') {
    button('replace-player', 'Replace player', () => {
      const replacement = makeVideo('movie')
      replacement.style.cssText = video.style.cssText
      replacement.src = source
      video.replaceWith(replacement)
      video.pause()
      video = replacement
    })
  }
  button('fixture-play', 'Play', () => play(video), '#transport')
  button('fixture-pause', 'Pause', () => video.pause(), '#transport')
  button(
    'fixture-seek',
    'Seek to 01:14',
    () => {
      video.currentTime = 74
    },
    '#transport',
  )
  button(
    'fixture-restart',
    'Restart',
    () => {
      video.currentTime = 0
    },
    '#transport',
  )
  update()
}

function update() {
  const range = video.buffered
  let seconds = 0
  for (let i = 0; i < range.length; ++i) {
    if (range.start(i) <= video.currentTime && range.end(i) >= video.currentTime) {
      seconds = range.end(i) - video.currentTime
    }
  }
  state.textContent = video.error
    ? 'Error'
    : video.ended
      ? 'Ended'
      : video.seeking
        ? 'Seeking'
        : video.paused
          ? 'Paused'
          : video.readyState < 3
            ? 'Buffering'
            : 'Playing'
  time.textContent = video.currentTime.toFixed(3) + ' s'
  rate.textContent = video.playbackRate.toFixed(2) + '×'
  buffer.textContent = seconds.toFixed(1) + ' s buffered'
  // The burned clock advances on every video frame. The diagnostic labels need less work.
  setTimeout(update, 120)
}

async function hls() {
  const { default: Hls } = await import('hls.js')
  if (!Hls.isSupported()) throw new Error('This fixture needs Media Source Extensions')
  const stream = new Hls({ maxBufferLength: 4, maxMaxBufferLength: 4, backBufferLength: 4 })
  stream.attachMedia(video)
  stream.loadSource('/media/movie.m3u8')
  stream.on(Hls.Events.ERROR, (_, data) => {
    if (data.fatal) notice.textContent = data.details
  })
  let stopped = false
  const toggle = button('stall', 'Stop loading segments', () => {
    stopped = !stopped
    if (stopped) stream.stopLoad()
    else stream.startLoad(video.currentTime)
    toggle.textContent = stopped ? 'Resume loading' : 'Stop loading segments'
    notice.textContent = stopped
      ? 'No more segments will load until you resume.'
      : 'Loading resumed.'
  })
}

function ads() {
  const swap = button('swap-ad', 'Swap source', () => schedule(false))
  const overlay = button('overlay-ad', 'Overlay ad', () => schedule(true))
  const stitched = button('stitched', 'Stitched ad at 00:12', () => {
    video.src = '/media/stitched.mp4'
    video.currentTime = 12
    play(video)
    notice.textContent = 'At 00:27 the movie returns at 00:12. Align the extra 15 seconds locally.'
  })

  function schedule(useOverlay: boolean) {
    for (const control of [swap, overlay, stitched]) control.disabled = true
    notice.textContent = 'Ad scheduled…'
    // A player initiates this interruption independently of a viewer's play/pause gesture.
    setTimeout(() => {
      const muted = video.muted
      const position = video.currentTime
      const previous = video.src
      const playing = !video.paused
      const ad = useOverlay ? makeVideo('overlay') : video
      if (useOverlay) {
        video.pause()
        stage.append(ad)
      }
      ad.src = '/media/ad.mp4'
      ad.muted = true
      play(ad)
      notice.textContent = '15-second break in progress.'
      ad.addEventListener(
        'ended',
        () => {
          if (useOverlay) ad.remove()
          else {
            video.src = previous
            video.currentTime = position
            video.muted = muted
          }
          if (playing) play(video)
          for (const control of [swap, overlay, stitched]) control.disabled = false
          notice.textContent = 'Main player restored.'
        },
        { once: true },
      )
    }, 1400)
  }
}

function episodes() {
  let episode = 1
  let line = 1
  function load(autoplay: boolean) {
    episode = Number(/^\/spa\/episode\/(\d+)$/.exec(location.pathname)?.[1]) || 1
    document.title = 'Clock series · Episode ' + episode
    element('h1').textContent = document.title
    video.src = source + '?ep=' + episode + '&line=' + line
    notice.textContent = 'Episode ' + episode + ' · Line ' + line
    if (autoplay) play(video)
  }
  function next() {
    history.pushState({}, '', '/spa/episode/' + (episode + 1))
    load(true)
  }
  button('line', 'Switch line', () => {
    const previous = video.currentTime
    const playing = !video.paused
    line = line === 1 ? 2 : 1
    load(playing)
    video.currentTime = previous
  })
  button('next-episode', 'Next episode', next)
  button('auto-next', 'Play final 3 seconds', () => {
    video.currentTime = video.duration - 3
    play(video)
  })
  video.addEventListener('ended', () => {
    const finished = episode
    setTimeout(() => {
      if (video.ended && episode === finished) next()
    }, 200)
  })
  addEventListener('popstate', () => load(false))
  load(false)
}
