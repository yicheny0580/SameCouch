// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { fireEvent, screen, waitFor } from '@testing-library/dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Access } from './access'

const create = vi.fn(async () => ({ id: 42 }))
const query = vi.fn(async () => [{ id: 7, windowId: 5 }])
const get = vi.fn(async () => ({ id: 7, windowId: 5 }))
const update = vi.fn(async () => ({}))
const check = vi.fn(async () => false)
const onUpdated = { addListener: vi.fn(), removeListener: vi.fn() }
const onRemoved = { addListener: vi.fn(), removeListener: vi.fn() }
const onChanged = { addListener: vi.fn(), removeListener: vi.fn() }
beforeEach(() => {
  vi.clearAllMocks()
  check.mockResolvedValue(false)
  query.mockResolvedValue([{ id: 7, windowId: 5 }])
  get.mockResolvedValue({ id: 7, windowId: 5 })
  vi.stubGlobal('SAMECOUCH_LOCAL', false)
  vi.stubGlobal('SAMECOUCH_JOIN', 'https://join.example.invalid')
  vi.stubGlobal('SAMECOUCH_RELAY', 'wss://relay.example.invalid')
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: check, getManifest: () => ({ version: '1.2.3.4' }) },
    storage: { session: { onChanged } },
    tabs: { create, query, get, update, onUpdated, onRemoved },
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
it('offers sign-in only when needed and rechecks the login tab without sending an invite', async () => {
  const view = render(
    <Access>
      <button>Create room</button>
    </Access>,
  )
  const signIn = await screen.findByRole('button', { name: 'Sign in' })
  expect(screen.getByText('v1.2.3.4')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Privacy' }).getAttribute('href')).toBe(
    'https://join.example.invalid/privacy.html',
  )
  expect(screen.queryByText('Create room')).toBeNull()
  expect(check).toHaveBeenCalledWith({ to: 'sw', type: 'welcome-access' })
  expect(create).not.toHaveBeenCalled()
  fireEvent.click(signIn)
  await waitFor(() => expect(create).toHaveBeenCalledOnce())
  expect(create).toHaveBeenCalledExactlyOnceWith({
    url: 'https://relay.example.invalid/v1/sign-in',
  })
  const updated = onUpdated.addListener.mock.calls.at(-1)?.[0] as (
    id: number,
    changes: object,
  ) => void
  act(() => updated(8, { status: 'complete' }))
  act(() => updated(42, { status: 'loading' }))
  expect(check).toHaveBeenCalledTimes(1)
  query.mockResolvedValue([{ id: 42, windowId: 5 }])
  check.mockResolvedValue(true)
  act(() => updated(42, { status: 'complete' }))
  expect(await screen.findByText('Create room')).toBeTruthy()
  expect(check).toHaveBeenLastCalledWith({ to: 'sw', type: 'access' })
  expect(update).toHaveBeenCalledExactlyOnceWith(7, { active: true })
  // Revisiting the account page later must not switch the user back again.
  const revisit = onUpdated.addListener.mock.calls.at(-1)?.[0] as typeof updated
  await act(async () => revisit(42, { status: 'complete' }))
  expect(check).toHaveBeenCalledTimes(3)
  expect(update).toHaveBeenCalledTimes(1)
  view.unmount()
  expect(onUpdated.removeListener).toHaveBeenCalledWith(updated)
})
it.each(['switched', 'moved', 'closed'])(
  'leaves focus alone when the original tab was %s',
  async (reason) => {
    render(<Access>Ready</Access>)
    fireEvent.click(await screen.findByText('Sign in'))
    await waitFor(() => expect(create).toHaveBeenCalledOnce())
    query.mockResolvedValue([{ id: reason === 'switched' ? 19 : 42, windowId: 5 }])
    if (reason === 'closed') get.mockRejectedValueOnce(new Error('No tab'))
    if (reason === 'moved') get.mockResolvedValue({ id: 7, windowId: 9 })
    check.mockResolvedValue(true)
    fireEvent.click(screen.getByText('Check again'))
    expect(await screen.findByText('Ready')).toBeTruthy()
    expect(check).toHaveBeenLastCalledWith({ to: 'sw', type: 'access' })
    expect(update).not.toHaveBeenCalled()
  },
)

it('rechecks the cookie if login finishes during an older probe', async () => {
  let finish!: (result: boolean) => void
  const pending = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  check.mockResolvedValueOnce(false).mockReturnValueOnce(pending).mockResolvedValueOnce(true)
  render(<Access>Ready</Access>)
  fireEvent.click(await screen.findByText('Sign in'))
  await waitFor(() => expect(create).toHaveBeenCalledOnce())
  fireEvent.click(screen.getByText('Check again'))
  await waitFor(() => expect(check).toHaveBeenCalledTimes(2))
  const updated = onUpdated.addListener.mock.calls.at(-1)?.[0] as (
    id: number,
    changes: object,
  ) => void
  act(() => updated(42, { status: 'complete' }))
  expect(check).toHaveBeenCalledTimes(2)
  finish(false)
  expect(await screen.findByText('Ready')).toBeTruthy()
  expect(check).toHaveBeenCalledTimes(3)
})

it('offers manual recovery if a sign-in tab is gone or an existing session expires', async () => {
  render(<Access reconnecting />)
  fireEvent.click(await screen.findByText('Sign in'))
  expect(check).toHaveBeenCalledExactlyOnceWith({ to: 'sw', type: 'access' })
  expect(screen.queryByText('v1.2.3.4')).toBeNull()
  await waitFor(() => expect(create).toHaveBeenCalledOnce())
  const removed = onRemoved.addListener.mock.calls.at(-1)?.[0] as (id: number) => void
  act(() => removed(42))
  await waitFor(() => expect(check).toHaveBeenCalledTimes(2))
  check.mockResolvedValue(true)
  fireEvent.click(screen.getByText('Check again'))
  await waitFor(() => expect(screen.queryByText('Sign in')).toBeNull())
})
it('handles offline recovery without opening a tab automatically', async () => {
  check.mockRejectedValueOnce(new Error('Offline'))
  render(<Access>Ready</Access>)
  expect(await screen.findByText('Can’t reach SameCouch.')).toBeTruthy()
  check.mockResolvedValue(true)
  fireEvent(window, new Event('online'))
  expect(await screen.findByText('Ready')).toBeTruthy()
  expect(check).toHaveBeenLastCalledWith({ to: 'sw', type: 'access' })
  expect(create).not.toHaveBeenCalled()
})

it('only shows progress when the initial check is slow', async () => {
  vi.useFakeTimers()
  let finish!: (ready: boolean) => void
  check.mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      finish = resolve
    }),
  )
  render(<Access>Ready</Access>)
  await act(() => vi.advanceTimersByTimeAsync(299))
  expect(screen.queryByRole('status')).toBeNull()
  await act(() => vi.advanceTimersByTimeAsync(1))
  expect(screen.getByRole('status').textContent).toBe('Checking access…')
  await act(async () => finish(true))
  expect(screen.getByText('Ready')).toBeTruthy()
  expect(screen.queryByRole('status')).toBeNull()
})

it('dismisses cached controls when a real check fails in another window', async () => {
  check.mockResolvedValue(true)
  const view = render(<Access>Ready</Access>)
  expect(await screen.findByText('Ready')).toBeTruthy()
  const changed = onChanged.addListener.mock.calls.at(-1)?.[0] as (value: object) => void
  act(() => changed({ resume: { newValue: [] } }))
  expect(screen.getByText('Ready')).toBeTruthy()
  act(() => changed({ accessCheckedAt: { oldValue: 123 } }))
  expect(screen.getByText('Sign in')).toBeTruthy()
  expect(check).toHaveBeenCalledOnce()
  view.unmount()
  expect(onChanged.removeListener).toHaveBeenCalledWith(changed)
})
it('avoids verification for the local extension', () => {
  vi.stubGlobal('SAMECOUCH_LOCAL', true)
  render(<Access>Local</Access>)
  expect(screen.getByText('Local')).toBeTruthy()
  expect(check).not.toHaveBeenCalled()
})
