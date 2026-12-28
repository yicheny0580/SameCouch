import { readFile, stat } from 'node:fs/promises'
import { describe, it, expect, vi } from 'vitest'
import { workerBinding, withBinding } from './access'
import { syncAccess } from './sync-access'
import { allowedEmails, parseConfig } from '@samecouch/worker/access-config'

const first = 'a@example.invalid'
const second = 'a+invite@example.invalid'
const env = {
  SAMECOUCH_BUILD: 'store',
  SAMECOUCH_RELAY_ORIGIN: 'wss://room.watch',
  SAMECOUCH_EXTENSION_ID: 'abcdefghijklmnop'.repeat(2),
  SAMECOUCH_ACCESS_AUD: 'a'.repeat(64),
  SAMECOUCH_ACCESS_POLICY_ID: '12345678-1234-1234-1234-123456789abc',
  CLOUDFLARE_ACCOUNT_ID: 'b'.repeat(32),
  SAMECOUCH_POLICY_TOKEN: 'fixture',
  SAMECOUCH_ALLOWED_EMAILS: first,
}
function policy(emails: string[]) {
  return {
    id: env.SAMECOUCH_ACCESS_POLICY_ID,
    name: 'SameCouch beta',
    decision: 'allow',
    reusable: true,
    app_count: 1,
    require: [],
    exclude: [],
    connection_rules: { rdp: {} },
    include: emails.map((email) => ({ email: { email } })),
  }
}
function result(value: unknown) {
  return Response.json({ success: true, result: value })
}

describe('private deployment configuration', () => {
  it('accepts one literal email per line, preserving aliases and normalizing case', () => {
    expect(allowedEmails(' ' + first.toUpperCase() + '\r\n' + second + ' \n')).toEqual([
      second,
      first,
    ])
  })
  it.each([
    undefined,
    '',
    '\n',
    '@example.invalid',
    '*@example.invalid',
    'a@localhost',
    'a..b@example.invalid',
    first + ',' + second,
    first + '\n\n' + second,
    first + '\n' + first.toUpperCase(),
    Array.from({ length: 51 }, (_, i) => i + first).join('\n'),
  ])('rejects missing, ambiguous and oversized membership %#', async (value) => {
    const bad = { ...env, SAMECOUCH_ALLOWED_EMAILS: value }
    const request = vi.fn<typeof fetch>()
    expect(() => workerBinding(bad)).toThrow()
    await expect(syncAccess(bad, request)).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })
  it('rotates leases only for effective configuration changes', () => {
    const binding = (raw: string) =>
      parseConfig(workerBinding({ ...env, SAMECOUCH_ALLOWED_EMAILS: raw }))!
    const a = binding(first + '\n' + second)
    expect(a).toEqual(binding(second + '\n' + first.toUpperCase()))
    expect(binding(first).revision).not.toBe(a.revision)
    expect(() => workerBinding({ ...env, SAMECOUCH_ACCESS_AUD: 'broken' })).toThrow()
    expect(() => workerBinding({ ...env, SAMECOUCH_EXTENSION_ID: '' })).toThrow()
    expect(parseConfig('{')).toBeUndefined()
    expect(parseConfig(JSON.stringify({ ...a, emails: ['*'] }))).toBeUndefined()
  })
  it('removes the private temporary file even after an unsuccessful upload', async () => {
    let path = ''
    await expect(
      withBinding({ SAMECOUCH_ACCESS: 'fixture' }, async (file) => {
        path = file
        expect((await stat(file)).mode & 0o777).toBe(0o600)
        expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ SAMECOUCH_ACCESS: 'fixture' })
        throw new Error('upload failed')
      }),
    ).rejects.toThrow('upload failed')
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('Access policy synchronization', () => {
  it('checks a pending change without writing during preflight', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(result(policy([second])))
    expect(await syncAccess(env, request, true)).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0]?.[1]?.method).toBe('GET')
  })
  it('does not rewrite an equivalent policy', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(result(policy([first, second])))
    expect(
      await syncAccess({ ...env, SAMECOUCH_ALLOWED_EMAILS: first + '\n' + second }, request),
    ).toBe(false)
    expect(request).toHaveBeenCalledExactlyOnceWith(
      'https://api.cloudflare.com/client/v4/accounts/' +
        env.CLOUDFLARE_ACCOUNT_ID +
        '/access/policies/' +
        env.SAMECOUCH_ACCESS_POLICY_ID,
      expect.objectContaining({ method: 'GET', redirect: 'error' }),
    )
  })
  it('adds and removes in one replacement, then verifies by reading back', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(result(policy([second])))
      .mockResolvedValueOnce(result({}))
      .mockResolvedValueOnce(result(policy([first])))
    expect(await syncAccess(env, request)).toBe(true)
    expect(request.mock.calls.map(([, options]) => options?.method)).toEqual(['GET', 'PUT', 'GET'])
    expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toEqual({
      name: 'SameCouch beta',
      decision: 'allow',
      require: [],
      exclude: [],
      include: policy([first]).include,
    })
  })
  it.each([
    { app_count: 2 },
    { decision: 'deny' },
    { reusable: false },
    { id: 'other' },
    { name: 'other' },
    { require: [{}] },
    { exclude: [{}] },
    { include: [{ everyone: {} }] },
    { include: [{ email: { email: first }, other: true }] },
    { session_duration: '8h' },
    { approval_required: true },
    { connection_rules: { ssh: {} } },
  ])('refuses to overwrite a changed or shared policy %#', async (change) => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(result({ ...policy([second]), ...change }))
    await expect(syncAccess(env, request)).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('fails on stale readback or upstream errors without printing addresses', async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async () => result(policy([second])))
    await expect(syncAccess(env, request)).rejects.toThrow(/does not match/)
    request.mockResolvedValueOnce(Response.json({ success: false, errors: [first] }))
    await expect(syncAccess(env, request)).rejects.toThrow('Cloudflare Access policy GET failed.')
    request.mockRejectedValueOnce(new Error(first))
    await expect(syncAccess(env, request)).rejects.toThrow('Cloudflare Access policy GET failed.')
    await expect(syncAccess({ ...env, SAMECOUCH_POLICY_TOKEN: '' }, request)).rejects.toThrow(
      /token/,
    )
  })
})
