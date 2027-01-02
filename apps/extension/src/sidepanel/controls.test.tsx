// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { fireEvent, screen, waitFor } from '@testing-library/dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initialRoom } from '@samecouch/sync-core/room'
import type { Intent, SessionView } from '../shared'
import { Welcome as WelcomeForm } from './welcome'
import { Watch, Settings, Alignment } from './watch'
import { Attachment as Source } from './source'
import { useActiveTab } from './active-tab'
import { Picker } from './picker'
import { Chat, People, Invite } from './social'
import { formatTime } from './api'

function Welcome(props: ComponentProps<typeof WelcomeForm>) {
  return <WelcomeForm {...props} tab={useActiveTab()} />
}

function Attachment(props: ComponentProps<typeof Source>) {
  return <Source {...props} activeTab={useActiveTab(props.session)} />
}

const set = vi.fn()
const request = vi.fn()
const closePanel = vi.fn(async () => {})
const containingTab = vi.fn<() => Promise<chrome.tabs.Tab | undefined>>()
const contains = vi.fn<() => Promise<boolean>>()
const activated = { addListener: vi.fn(), removeListener: vi.fn() }
const granted = { addListener: vi.fn(), removeListener: vi.fn() }
const revoked = { addListener: vi.fn(), removeListener: vi.fn() }
const messages = { addListener: vi.fn(), removeListener: vi.fn() }
const getTab = vi.fn<() => Promise<Partial<chrome.tabs.Tab>>>()
const tabs = vi.fn<() => Promise<Partial<chrome.tabs.Tab>[]>>()
const run = vi.fn<(intent: Intent) => void>()
const media = {
  mediaId: 'yt:abcdefghijk',
  mediaUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
  title: 'Episode 1',
  duration: 1200,
}
function attachedPlayer(): NonNullable<SessionView['selected']> {
  return {
    ...media,
    label: 'My cut',
    page: media.mediaUrl,
    generation: 4,
    tabId: 3,
    frameId: 0,
    documentId: 'doc',
    videoId: 'movie',
    time: 57,
    paused: true,
    rate: 1,
    score: 5,
  }
}
function sample(): SessionView {
  return {
    id: 'r',
    me: 'one',
    host: true,
    name: 'Mia',
    connection: 'online',
    current: 94,
    connectedAt: 100,
    presence: 'ready',
    playbackReady: false,
    candidates: [],
    scanHosts: [],
    searching: false,
    picking: false,
    sharing: false,
    opening: false,
    reopenHost: 'www.youtube.com',
    invite: 'private',
    offset: 0,
    manualAd: false,
    aligning: false,
    follow: false,
    followHost: false,
    precise: false,
    waiting: false,
    idleWarning: false,
    chat: [],
    room: {
      ...initialRoom(),
      episode: 2,
      anchor: {
        ...media,
        rev: 2,
        playing: false,
        rate: 1,
        anchorMediaTime: 94,
        anchorServerTime: 0,
        updatedBy: 'one',
      },
      members: { one: { name: 'Mia', host: true, since: 1, state: 'ready', next: null } },
    },
  }
}

beforeEach(() => {
  tabs.mockResolvedValue([{ id: 10, index: 0, url: media.mediaUrl }])
  contains.mockResolvedValue(false)
  vi.stubGlobal('SAMECOUCH_LOCAL', false)
  vi.stubGlobal('SAMECOUCH_RELAY', 'wss://relay.watch')
  vi.stubGlobal('SAMECOUCH_JOIN', 'https://join.watch')
  vi.stubGlobal('chrome', {
    sidePanel: { close: closePanel },
    storage: { local: { get: async () => ({}), set } },
    permissions: { request, contains, onAdded: granted, onRemoved: revoked },
    tabs: {
      getCurrent: containingTab,
      get: getTab,
      query: tabs,
      update: vi.fn().mockResolvedValue({}),
      onActivated: activated,
      onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
      onMoved: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: { id: 'extension', onMessage: messages, getManifest: () => ({ version: '2.4.7' }) },
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
describe('panel controls', () => {
  it('explains who needs to check a blocked player, without sharing their local reason', () => {
    const s = sample()
    s.selected = attachedPlayer()
    s.playbackReady = true
    s.playerState = 'ready'
    s.room.couch = true
    s.room.members.two = { ...s.room.members.one!, host: false, name: 'Ben', state: 'blocked' }
    const view = render(<Watch session={s} run={run} />)
    expect(screen.getByText('Waiting for Ben to check their video')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Continue now' })).toBeTruthy()
    s.room.members.three = { ...s.room.members.two, name: 'Jen', state: 'buffering' }
    view.rerender(<Watch session={s} run={run} />)
    expect(screen.getByText('Waiting for Ben (player blocked), Jen')).toBeTruthy()
    expect(run).not.toHaveBeenCalled()
  })

  it('distinguishes the room connection, local loading, shared controls and a host lock', async () => {
    const s = sample()
    s.host = false
    s.selected = { ...attachedPlayer(), tabId: 10 }
    s.room.members.two = { ...s.room.members.one!, host: true, name: 'Ben' }
    s.playerState = 'buffering'
    const panel = render(<Attachment session={s} run={run} />)
    expect(await screen.findByText('Syncing to 01:34…')).toBeTruthy()
    expect(screen.queryByText('Synced')).toBeNull()
    s.playbackReady = true
    s.playerState = 'ready'
    panel.rerender(<Attachment session={s} run={run} />)
    expect(screen.getByText('Synced')).toBeTruthy()
    expect(screen.getByText(/Press Play on the video/)).toBeTruthy()
    expect(screen.queryByTestId('follow-host')).toBeNull()
    s.room.locked = true
    panel.rerender(<Attachment session={s} run={run} />)
    expect(screen.queryByText(/Press Play/)).toBeNull()
    expect(screen.getByText('Only the host can control playback.')).toBeTruthy()
    s.playerState = 'blocked'
    s.playbackReady = false
    s.detail = 'Click to play on the video'
    panel.rerender(<Attachment session={s} run={run} />)
    expect(screen.queryByText('Synced')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe(s.detail)
  })

  it('shows no remote control while joining, loading a player or waiting for site access', () => {
    const s = sample()
    s.host = false
    s.room.members.two = { ...s.room.members.one!, name: 'Ben', host: true }
    const panel = render(<Watch session={s} run={run} />)
    for (const change of [
      {},
      { opening: true },
      { selected: attachedPlayer(), playerState: 'buffering' as const },
      { selected: attachedPlayer(), playerState: 'blocked' as const },
    ]) {
      panel.rerender(<Watch session={{ ...s, ...change }} run={run} />)
      expect(screen.queryByRole('button')).toBeNull()
      expect(screen.queryByRole('slider')).toBeNull()
      expect(screen.queryByLabelText('Room speed')).toBeNull()
    }
    panel.rerender(
      <Watch
        session={{ ...s, selected: attachedPlayer(), playbackReady: true, playerState: 'ready' }}
        run={run}
      />,
    )
    fireEvent.click(screen.getByLabelText('Play room'))
    expect(run).toHaveBeenCalledExactlyOnceWith({
      action: 'play',
      target: { generation: 4, episode: s.room.episode },
    })
  })

  it('shows a quiet slow-player hint and offers a local catch-up only when ready', async () => {
    const s = sample()
    s.selected = { ...attachedPlayer(), tabId: 10 }
    s.playbackReady = true
    s.playerState = 'ready'
    s.syncIssue = 'slow'
    const view = render(<Attachment session={s} run={run} />)
    expect((await screen.findByRole('status')).textContent).toContain('Playback is slow')
    expect(screen.queryByRole('button', { name: 'Match room time' })).toBeNull()
    view.rerender(<Attachment session={{ ...s, syncIssue: 'drifted' }} run={run} />)
    fireEvent.click(screen.getByRole('button', { name: 'Match room time' }))
    expect(run).toHaveBeenCalledExactlyOnceWith({
      action: 'match-time',
      generation: 4,
      episode: s.room.episode,
    })
    view.rerender(
      <Attachment session={{ ...s, selected: attachedPlayer(), syncIssue: 'drifted' }} run={run} />,
    )
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Sync this tab' })).toHaveLength(1)
    view.rerender(<Attachment session={{ ...s, syncIssue: undefined }} run={run} />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('collapses an automatic choice without switching tabs, losing the picker or choosing a video', async () => {
    const s = sample()
    s.picking = true
    s.scanTab = 10
    s.searching = true
    tabs.mockResolvedValue([{ id: 10, title: 'Two videos', url: media.mediaUrl, index: 1 }])
    const view = render(<Attachment session={s} run={run} />)
    const tab = await screen.findByRole('button', { name: /Two videos/, expanded: true })
    tab.focus()
    fireEvent.click(tab)
    expect(chrome.tabs.update).not.toHaveBeenCalled()
    expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'cancel-scan' })
    view.rerender(<Attachment session={sample()} run={run} />)
    expect(screen.getByRole('button', { name: /Two videos/, expanded: false })).toBe(tab)
    expect(document.activeElement).toBe(tab)
    expect(screen.queryByText(/Looking for videos/)).toBeNull()
    expect(screen.queryByRole('group', { name: 'Use selection' })).toBeNull()
    fireEvent.click(tab)
    expect(chrome.tabs.update).toHaveBeenCalledExactlyOnceWith(10, { active: true })
    expect(run).toHaveBeenLastCalledWith({ action: 'pick', tabId: 10, page: media.mediaId })
  })

  it('explains which clock changes before selecting a player and keeps the choice local', async () => {
    const s = sample()
    s.picking = true
    s.scanTab = 10
    s.candidates = [{ ...attachedPlayer(), tabId: 10 }]
    render(<Attachment session={s} run={run} />)
    const room = await screen.findByRole('button', { name: 'Set room video', pressed: true })
    expect(screen.getByText(/title, link and position/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Match room time' }))
    expect(room.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(/Only your player/)).toBeTruthy()
    expect(screen.queryByText(/title, link and position/)).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('omits choices that do nothing for the only attached player but lets a host share a different cut', async () => {
    const s = sample()
    s.picking = true
    s.scanTab = 10
    const player = { ...attachedPlayer(), tabId: 10 }
    s.selected = player
    s.candidates = [player]
    const view = render(<Attachment session={s} run={run} />)
    await screen.findByRole('button', { name: /Video 1/ })
    expect(screen.queryByRole('group', { name: 'Use selection' })).toBeNull()
    expect(screen.queryByText(/title, link and position/)).toBeNull()
    const copy = { ...player, mediaId: 'yt:zyxwvutsrqp' }
    view.rerender(<Attachment session={{ ...s, selected: copy, candidates: [copy] }} run={run} />)
    expect(screen.getByRole('button', { name: 'Set room video' })).toBeTruthy()
  })

  it('explains tighter sync without changing playback or enabling it', () => {
    const s = sample()
    s.selected = attachedPlayer()
    render(<Settings session={s} run={run} />)
    fireEvent.click(screen.getByText('Player settings'))
    const help = screen.getByRole('button', { name: 'About tighter sync', expanded: false })
    const toggle = screen.getByRole('switch', { name: 'Tighter sync', checked: false })
    help.focus()
    fireEvent.click(help)
    expect(help.getAttribute('aria-expanded')).toBe('true')
    const note = document.getElementById(help.getAttribute('aria-controls')!)
    expect(note?.textContent).toMatch(/speed/i)
    expect(note?.textContent).toMatch(/steadier/i)
    expect(note?.hidden).toBe(false)
    fireEvent.keyDown(help, { key: 'Escape' })
    expect(help.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(help)
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(toggle)
    expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'precise', on: true })
  })

  it.each(['ready', 'missing', 'away'] as const)(
    'promotes a new share for the host while browsing (%s)',
    async (presence) => {
      const s = sample()
      s.presence = presence
      s.room.members.two = { ...s.room.members.one!, name: 'Ben', host: false }
      tabs.mockResolvedValue([{ id: 11, url: 'https://movie.example/new' }])
      render(<Attachment session={s} run={run} />)
      await waitFor(() =>
        expect(document.querySelector('.attachment .primary')?.textContent).toBe('Share new video'),
      )
      fireEvent.click(screen.getByRole('button', { name: 'Share new video' }))
      await waitFor(() =>
        expect(run).toHaveBeenCalledExactlyOnceWith({
          action: 'share',
          episode: s.room.episode,
          tabId: 11,
          page: 'web:https://movie.example/new',
        }),
      )
    },
  )

  it.each([true, false])(
    'promotes opening a new room video while looking at the old tab, host %s',
    async (host) => {
      const s = sample()
      s.host = host
      s.presence = 'waiting'
      s.room.members.two = { ...s.room.members.one!, name: 'Ben', host: !host }
      tabs.mockResolvedValue([{ id: 11, url: 'https://movie.example/old' }])
      render(<Attachment session={s} run={run} />)
      await waitFor(() =>
        expect(document.querySelector('.attachment .primary')?.textContent).toBe('Open and sync'),
      )
      expect(screen.getByText('www.youtube.com')).toBeTruthy()
      expect(screen.getByTestId('share').classList.contains('primary')).toBe(false)
      fireEvent.click(screen.getByTestId('reopen'))
      expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'reopen', episode: s.room.episode })
    },
  )

  it('keeps a guest on the right video one click from attaching it', async () => {
    const s = sample()
    s.host = false
    s.presence = 'waiting'
    s.room.members.two = { ...s.room.members.one!, name: 'Ben', host: true }
    render(<Attachment session={s} run={run} />)
    const button = await screen.findByRole('button', { name: 'Sync this tab' })
    expect(screen.queryByTestId('choose')).toBeNull()
    expect(screen.queryByTestId('reopen')).toBeNull()
    expect(screen.queryByTestId('share-new')).toBeNull()
    await waitFor(() => expect(button.hasAttribute('disabled')).toBeFalsy())
    expect(button.classList.contains('primary')).toBe(true)
    fireEvent.click(button)
    await waitFor(() =>
      expect(run).toHaveBeenCalledExactlyOnceWith({
        action: 'attach',
        tabId: 10,
        page: media.mediaId,
      }),
    )
  })

  it('retires the closed player immediately, keeping a visible picker and a one-click share', async () => {
    const s = sample()
    render(
      <>
        <Watch session={s} run={run} />
        <Attachment session={s} run={run} />
      </>,
    )
    expect(screen.queryByText('Episode 1')).toBeNull()
    expect(screen.queryByRole('slider')).toBeNull()
    expect(screen.getByRole('button', { name: 'Other tabs' }).textContent).toBe('Other tabs')
    fireEvent.click(await screen.findByRole('button', { name: 'Share current video' }))
    await waitFor(() =>
      expect(run).toHaveBeenCalledExactlyOnceWith({
        action: 'share',
        tabId: 10,
        page: media.mediaId,
        episode: s.room.episode,
      }),
    )
  })

  it('offers opening the shared episode on the invitation page without scanning the invitation', async () => {
    tabs.mockResolvedValue([{ id: 11, url: 'https://join.watch/j/room', title: 'Join room' }])
    const s = sample()
    s.host = false
    s.room.members.two = { ...s.room.members.one!, name: 'Ben', host: true }
    render(<Attachment session={s} run={run} />)
    await waitFor(() => expect(screen.queryByTestId('share')).toBeNull())
    const open = screen.getByRole('button', { name: /Open and sync/ })
    expect(open.classList.contains('primary')).toBe(true)
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.getByRole('heading').textContent).toContain(media.title)
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(open)
    expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'reopen', episode: s.room.episode })
  })

  it('keeps ungranted and invitation tabs out of the list and shows a visible choice for granted tabs', async () => {
    tabs
      .mockResolvedValueOnce([{ id: 11 }])
      .mockResolvedValueOnce([{ id: 11 }])
      .mockResolvedValue([
        { id: 11, title: 'No access', index: 0 },
        { id: 12, title: 'Join room', url: 'https://join.watch/j/room', index: 1 },
        { id: 14, title: 'Movie', url: media.mediaUrl, index: 2 },
      ])
    render(<Attachment session={sample()} run={run} />)
    await screen.findByText(/toolbar on the video tab/)
    fireEvent.click(screen.getByRole('button', { name: 'Other tabs' }))
    expect(await screen.findByRole('button', { name: /Movie.*Tab 3/ })).toBeTruthy()
    expect(screen.queryByText('No access')).toBeNull()
    expect(screen.queryByText('Join room')).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('updates accessible tabs on a toolbar grant without replacing the focused tab button', async () => {
    const first = { id: 10, title: 'Original', url: media.mediaUrl, index: 0 }
    const second = { id: 12, title: 'New site', url: 'https://movie.example/other', index: 1 }
    tabs.mockResolvedValue([first, { id: 12, index: 1 }])
    const props = {
      session: sample(),
      run,
      share: true,
      change: vi.fn(),
      close: vi.fn(),
      collapse: vi.fn(),
      canSwitch: false,
    }
    const view = render(<Picker {...props} />)
    const original = await screen.findByRole('button', { name: /Original/ })
    original.focus()
    expect(screen.queryByText('New site')).toBeNull()

    tabs.mockResolvedValue([first, second])
    view.rerender(<Picker {...props} activeTab={{ tabId: second.id, page: second.url }} />)
    await screen.findByText('New site')
    expect(document.activeElement).toBe(original)
    expect(run).not.toHaveBeenCalled()
  })

  it('does not offer a second open while the first tab needs a toolbar grant', async () => {
    tabs.mockResolvedValue([{ id: 11 }])
    const s = sample()
    s.host = false
    s.room.members.two = { ...s.room.members.one!, name: 'Ben', host: true }
    s.scanTab = 11
    s.opening = true
    s.accessOrigin = new URL(media.mediaUrl).origin
    render(<Attachment session={s} run={run} />)
    expect(await screen.findByText(/toolbar/i)).toBeTruthy()
    expect(screen.queryByTestId('reopen')).toBeNull()
    expect(screen.queryByTestId('choose')).toBeNull()
    expect(run).not.toHaveBeenCalled()
    const allow = await screen.findByRole('button', { name: 'Always allow on www.youtube.com' })
    expect(screen.getByText('Not synced · Site access needed')).toBeTruthy()
    request.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    fireEvent.click(allow)
    await waitFor(() => expect(allow.hasAttribute('disabled')).toBe(false))
    expect(screen.getByText('Chrome didn’t grant access.')).toBeTruthy()
    expect(getTab).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
    getTab.mockResolvedValueOnce({ id: 11, url: media.mediaUrl })
    fireEvent.click(allow)
    await waitFor(() =>
      expect(run).toHaveBeenCalledExactlyOnceWith({
        action: 'check-video-tab',
        tabId: 11,
        episode: s.room.episode,
        page: media.mediaId,
      }),
    )
    expect(getTab).toHaveBeenCalledExactlyOnceWith(11)
    expect(request).toHaveBeenCalledWith({ origins: ['https://www.youtube.com/*'] })
  })

  it('keeps the panel open when Chrome withholds a toolbar grant during navigation', async () => {
    const s = sample()
    s.scanTab = 11
    s.opening = true
    s.accessOrigin = new URL(media.mediaUrl).origin
    tabs.mockResolvedValue([{ id: 11, windowId: 3, status: 'loading' }])
    const panel = render(<Attachment session={s} run={run} />)
    await screen.findByText(/wait for the page to load/i)
    const notify = messages.addListener.mock.calls[0]?.[0] as (
      message: object,
      sender: object,
    ) => void
    const click = { to: 'picker', tabId: 11, windowId: 3, readable: false }
    await act(async () => notify(click, { id: 'extension' }))
    expect(closePanel).not.toHaveBeenCalled()
    tabs.mockResolvedValue([{ id: 11, windowId: 3, status: 'complete' }])
    const refresh = activated.addListener.mock.calls[0]?.[0] as () => void
    act(() => refresh())
    expect(await screen.findByText(/toolbar again/)).toBeTruthy()

    // The URL can become visible just before the grant's message arrives.
    tabs.mockResolvedValue([{ id: 11, windowId: 3, url: media.mediaUrl }])
    await act(async () => refresh())
    await act(async () => notify({ ...click, readable: true }, { id: 'extension' }))
    expect(closePanel).not.toHaveBeenCalled()
    panel.rerender(<Attachment session={{ ...s, opening: false }} run={run} />)
    await act(async () => notify({ ...click, readable: true }, { id: 'extension' }))
    expect(closePanel).toHaveBeenCalledExactlyOnceWith({ windowId: 3 })
    expect(request).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  it('does not ask for another grant while a previously allowed site loads', async () => {
    contains.mockResolvedValueOnce(true)
    const s = sample()
    s.opening = true
    s.accessOrigin = new URL(media.mediaUrl).origin
    render(<Attachment session={s} run={run} />)
    await act(async () => {
      await contains.mock.results[0]?.value
    })
    expect(screen.getByText('Opening video…')).toBeTruthy()
    expect(screen.queryByText(/toolbar|Site access needed|Always allow/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'cancel-scan' })
    expect(request).not.toHaveBeenCalled()
  })

  it('explains what joining shares before sending anything', () => {
    render(<Welcome run={run} state={{ to: 'panel', sessions: [], busy: false }} />)
    expect(screen.getByText('v2.4.7')).toBeTruthy()
    expect(screen.getByText(/name, playback status and messages/)).toBeTruthy()
    const link = screen.getByRole('link', { name: 'Privacy' })
    expect(link.getAttribute('href')).toBe('https://join.watch/privacy.html')
    expect(link.getAttribute('rel')).toContain('noreferrer')
    expect(run).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
  })

  it('offers one explicit click to create and share only the tab that was visible at that click', async () => {
    tabs.mockResolvedValue([{ id: 10, url: media.mediaUrl }])
    render(<Welcome run={run} state={{ to: 'panel', sessions: [], busy: false }} />)
    expect(screen.getByText(/video title and link/)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Create room and share video' }))
    await waitFor(() =>
      expect(run).toHaveBeenCalledExactlyOnceWith({
        action: 'create',
        name: 'Guest',
        video: { tabId: 10, page: media.mediaId },
      }),
    )
  })

  it.each([
    undefined,
    'chrome://newtab/',
    'https://join.watch/',
    'https://relay.watch/account',
    'https://chromewebstore.google.com/detail/test',
    'https://*.example/watch',
  ])('can create without sharing an unavailable page (%s)', async (url) => {
    tabs.mockResolvedValue([{ id: 11, url }])
    render(<Welcome run={run} state={{ to: 'panel', sessions: [], busy: false }} />)
    const create = await screen.findByRole('button', { name: 'Create room' })
    expect(screen.queryByTestId('create-share')).toBeNull()
    expect(screen.queryByTestId('site-access')).toBeNull()
    fireEvent.click(create)
    expect(run).toHaveBeenCalledExactlyOnceWith({
      action: 'create',
      name: 'Guest',
      video: undefined,
    })
    expect(request).not.toHaveBeenCalled()
  })

  it('follows a toolbar grant and revocation without sharing or losing the draft', async () => {
    tabs.mockResolvedValue([{ id: 11, windowId: 3 }])
    render(<Welcome run={run} state={{ to: 'panel', sessions: [], busy: false }} />)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Sam' } })
    await screen.findByRole('button', { name: 'Create room' })
    const notify = messages.addListener.mock.calls[0]?.[0] as (
      message: object,
      sender: object,
    ) => void
    tabs.mockResolvedValue([{ id: 11, windowId: 3, url: media.mediaUrl }])
    const click = { to: 'picker', tabId: 11, windowId: 3, readable: true }
    act(() => notify(click, { id: 'extension', tab: { id: 11 } }))
    act(() => notify({ ...click, windowId: 8 }, { id: 'extension' }))
    expect(tabs).toHaveBeenCalledTimes(1)
    act(() => notify(click, { id: 'extension' }))
    await screen.findByTestId('create-share')
    expect(closePanel).not.toHaveBeenCalled()
    await act(async () => notify(click, { id: 'extension' }))
    expect(closePanel).toHaveBeenCalledExactlyOnceWith({ windowId: 3 })
    tabs.mockResolvedValue([{ id: 11, windowId: 3 }])
    const removed = revoked.addListener.mock.calls[0]?.[0] as () => void
    act(() => removed())
    await screen.findByRole('button', { name: 'Create room' })
    expect(screen.getByDisplayValue('Sam')).toBeTruthy()
    expect(run).not.toHaveBeenCalled()
  })

  it('ignores late answers from the previous tab and rechecks a share at click time', async () => {
    let finish!: (tabs: Partial<chrome.tabs.Tab>[]) => void
    tabs.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    render(<Welcome run={run} state={{ to: 'panel', sessions: [], busy: false }} />)
    const refresh = activated.addListener.mock.calls[0]?.[0] as () => void
    act(() => refresh())
    const share = await screen.findByTestId('create-share')
    await act(async () => finish([{ id: 8 }]))
    expect(screen.getByTestId('create-share')).toBe(share)
    tabs.mockResolvedValue([{ id: 12, url: media.mediaUrl }])
    fireEvent.click(share)
    await screen.findByText(/tab changed/i)
    expect(run).not.toHaveBeenCalled()
  })

  it('only asks for the real site on request and keeps one-time use on denial', async () => {
    tabs.mockResolvedValue([{ id: 10, url: 'https://youtu.be/abcdefghijk?other=ignored' }])
    request.mockResolvedValueOnce(false)
    render(<Welcome run={run} state={{ to: 'panel', sessions: [], busy: false }} />)
    const allow = await screen.findByRole('button', { name: 'Always allow access to youtu.be' })
    expect(request).not.toHaveBeenCalled()
    fireEvent.click(allow)
    expect(request).toHaveBeenCalledExactlyOnceWith({ origins: ['https://youtu.be/*'] })
    await screen.findByText(/temporary/i)
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('create-share'))
    await waitFor(() =>
      expect(run).toHaveBeenCalledExactlyOnceWith({
        action: 'create',
        name: 'Guest',
        video: { tabId: 10, page: media.mediaId },
      }),
    )
  })

  it('removes the site prompt after approval and on later visits', async () => {
    request.mockResolvedValueOnce(true)
    const view = render(<Welcome run={run} state={{ to: 'panel', sessions: [], busy: false }} />)
    fireEvent.click(await screen.findByTestId('site-access'))
    await waitFor(() => expect(screen.queryByTestId('site-access')).toBeNull())
    expect(run).not.toHaveBeenCalled()
    view.unmount()
    contains.mockResolvedValue(true)
    render(<Welcome run={run} state={{ to: 'panel', sessions: [], busy: false }} />)
    await screen.findByTestId('create-share')
    await waitFor(() => expect(contains).toHaveBeenCalledTimes(2))
    expect(screen.queryByTestId('site-access')).toBeNull()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('saves only a nickname and dispatches the trimmed invite once', () => {
    render(<Welcome run={run} state={{ to: 'panel', sessions: [], busy: false }} />)
    const submit = screen.getByRole('button', { name: 'Join' })
    expect(submit.hasAttribute('disabled')).toBe(true)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Mia ' } })
    fireEvent.change(screen.getByLabelText('Invite link or code'), {
      target: { value: ' private-link ' },
    })
    fireEvent.click(submit)
    expect(run).toHaveBeenCalledExactlyOnceWith({
      action: 'join',
      name: 'Mia',
      value: 'private-link',
    })
    expect(set).toHaveBeenCalledExactlyOnceWith({ nickname: 'Mia' })
  })

  it('gives one specific recovery action while an unavailable tab is loading', async () => {
    tabs.mockResolvedValue([{ id: 10 }])
    const s = sample()
    s.notice = 'The video page is still loading.'
    render(<Attachment session={s} run={run} />)
    await act(async () => {
      await tabs.mock.results[0]?.value
    })
    expect(screen.queryByTestId('share')).toBeNull()
    expect(screen.getByText(/still loading/)).toBeTruthy()
    expect(screen.queryByText(/toolbar/)).toBeNull()
  })

  it('keeps the player grant separate from a toolbar grant', async () => {
    const s = sample()
    s.scanTab = 11
    s.scanHosts = ['https://player.example/*']
    request.mockRejectedValueOnce(new Error('Unavailable'))
    render(<Attachment session={s} run={run} />)
    const help = screen.getByText('Video missing?')
    expect(help.parentElement?.hasAttribute('open')).toBe(false)
    fireEvent.click(help)
    expect(screen.getByText(/Chrome remembers this choice/)).toBeTruthy()
    fireEvent.click(screen.getByText('Always allow on player.example'))
    expect((await screen.findByRole('status')).textContent).toContain('this player')
    expect(run).not.toHaveBeenCalled()
  })

  it('requests only the chosen frame origin and rescans only after approval', async () => {
    const s = sample()
    s.room.members.two = { ...s.room.members.one!, name: 'Ben', host: false }
    s.scanTab = 11
    s.scanHosts = ['https://player.example/*']
    request.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    getTab.mockResolvedValueOnce({ id: 11, url: media.mediaUrl })
    render(<Attachment session={s} run={run} />)
    fireEvent.click(screen.getByText('Video missing?'))
    const allow = screen.getByRole('button', { name: 'Always allow on player.example' })
    fireEvent.click(allow)
    expect((await screen.findByRole('status')).textContent).toContain('declined')
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(allow)
    await waitFor(() =>
      expect(run).toHaveBeenCalledExactlyOnceWith({
        action: 'check-video-tab',
        tabId: 11,
        episode: s.room.episode,
        frame: 'https://player.example/*',
        page: media.mediaId,
      }),
    )
    expect(request).toHaveBeenCalledWith({ origins: ['https://player.example/*'] })
    expect(getTab).toHaveBeenCalledExactlyOnceWith(11)
  })

  it('identifies an automatic break without offering to hold or align to the ad', () => {
    const s = sample()
    s.presence = 'in_ad'
    const screen = render(<Alignment session={s} run={run} />)
    expect(screen.getByTestId('ad-toggle').textContent).toBe('Ad detected')
    fireEvent.click(screen.getByTestId('ad-toggle'))
    fireEvent.click(screen.getByTestId('align'))
    fireEvent.click(screen.getByTestId('offset-minus'))
    fireEvent.click(screen.getByTestId('offset-plus'))
    expect(run).not.toHaveBeenCalled()
    s.presence = 'ready'
    screen.rerender(<Alignment session={s} run={run} />)
    expect(screen.getByTestId('ad-toggle').textContent).toBe('Hold for ad')
    fireEvent.click(screen.getByTestId('ad-toggle'))
    expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'hold' })
  })

  it('disables shared playback when locked and keeps local alignment independent', () => {
    const s = sample()
    s.selected = attachedPlayer()
    s.playbackReady = true
    s.playerState = 'ready'
    s.room.members.two = { ...s.room.members.one!, name: 'Ben', host: true }
    s.room.locked = true
    s.host = false
    render(
      <>
        <Watch session={s} run={run} />
        <Alignment session={s} run={run} />
        <Settings session={s} run={run} />
      </>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Play room' }))
    expect(screen.getByRole('slider').hasAttribute('disabled')).toBe(true)
    expect(screen.getByLabelText('Room speed').hasAttribute('disabled')).toBe(true)
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText('Minus one second'))
    expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'offset', value: -1 })
  })

  it('preserves two forward clicks without waiting for a fresh panel snapshot', () => {
    const s = sample()
    s.selected = attachedPlayer()
    s.playbackReady = true
    s.playerState = 'ready'
    const target = { episode: s.room.episode, generation: s.selected.generation }
    s.room.members.two = { ...s.room.members.one!, name: 'Ben', host: false }
    s.current = 4
    render(<Watch session={s} run={run} />)
    const next = screen.getByLabelText('Forward 10 seconds')
    fireEvent.click(next)
    fireEvent.click(next)
    expect(run.mock.calls.slice(-2)).toEqual([
      [{ target, action: 'skip', value: 10 }],
      [{ target, action: 'skip', value: 10 }],
    ])
  })

  it('edits the displayed offset without submitting intermediate, invalid or stale values', () => {
    const s = sample()
    s.selected = attachedPlayer()
    s.offset = 15.4
    const ui = render(<Alignment session={s} run={run} />)
    fireEvent.click(screen.getByTestId('offset'))
    const input = screen.getByLabelText('My offset in seconds')
    fireEvent.change(input, { target: { value: '1e8' } })
    fireEvent.click(screen.getByLabelText('Apply offset'))
    expect(run).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '-0,25' } })
    fireEvent.click(screen.getByLabelText('Apply offset'))
    expect(run).toHaveBeenCalledExactlyOnceWith({
      action: 'set-offset',
      value: -0.25,
      episode: 2,
      generation: 4,
    })
    fireEvent.click(screen.getByTestId('offset'))
    fireEvent.keyDown(screen.getByLabelText('My offset in seconds'), { key: 'Escape' })
    expect(screen.getByTestId('offset').textContent).toBe('+15.40s')
    fireEvent.click(screen.getByTestId('offset'))
    s.room.episode++
    ui.rerender(<Alignment session={s} run={run} />)
    expect(screen.queryByLabelText('My offset in seconds')).toBeNull()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('handles keyboard seeking, backward steps, replay and a long duration', () => {
    const s = sample()
    s.selected = attachedPlayer()
    s.playbackReady = true
    s.playerState = 'ready'
    const target = { episode: s.room.episode, generation: s.selected.generation }
    s.room.members.two = { ...s.room.members.one!, name: 'Ben', host: false, state: 'ended' }
    s.current = 4
    const ui = render(<Watch session={s} run={run} />)
    fireEvent.click(screen.getByLabelText('Back 10 seconds'))
    expect(run).toHaveBeenLastCalledWith({ target, action: 'skip', value: -10 })
    const slider = screen.getByRole('slider')
    fireEvent.change(slider, { target: { value: '86' } })
    fireEvent.keyUp(slider, { key: 'ArrowRight' })
    expect(run).toHaveBeenLastCalledWith({ target, action: 'seek', value: 86 })
    s.room.members.one!.state = 'ended'
    ui.rerender(<Watch session={s} run={run} />)
    fireEvent.click(screen.getByLabelText('Replay episode'))
    expect(run.mock.calls.slice(-2)).toEqual([
      [{ target, action: 'seek', value: 0 }],
      [{ target, action: 'play' }],
    ])
    expect(formatTime(7384.3)).toBe('2:03:04')
  })

  it('shows reactions on request and keeps chat text inert', () => {
    const s = sample()
    s.chat = [
      { seq: 3, from: 'two', name: 'Sam', text: '<video src="private">', time: 1, reaction: false },
    ]
    render(<Chat session={s} run={run} />)
    expect(screen.getByRole('log').querySelector('video')).toBeNull()
    expect(screen.queryByTestId('reaction')).toBeNull()
    fireEvent.click(screen.getByLabelText('Reactions'))
    fireEvent.click(screen.getByTestId('reaction'))
    expect(run).toHaveBeenCalledWith({ action: 'reaction', value: '❤️' })
    const field = screen.getByLabelText('Message')
    fireEvent.change(field, { target: { value: ' Next? ' } })
    fireEvent.click(screen.getByLabelText('Send message'))
    expect(run).toHaveBeenCalledWith({ action: 'chat', value: 'Next?' })
  })

  it('lets a guest rename in place and keeps the private link hidden until requested', () => {
    const s = sample()
    render(
      <>
        <Invite session={s} run={run} />
        <People session={s} run={run} />
      </>,
    )
    expect(screen.queryByLabelText('Nickname')).toBeNull()
    fireEvent.click(screen.getByLabelText('Change nickname'))
    fireEvent.change(screen.getByLabelText('Nickname'), { target: { value: ' Ana ' } })
    fireEvent.click(screen.getByText('Save'))
    expect(run).toHaveBeenCalledWith({ action: 'name', value: 'Ana' })
    expect(screen.getByTestId('invite').closest('[hidden]')).toBeTruthy()
    fireEvent.click(screen.getByTestId('invite-tab'))
    expect(screen.getByTestId('invite').closest('[hidden]')).toBeNull()
  })
})
