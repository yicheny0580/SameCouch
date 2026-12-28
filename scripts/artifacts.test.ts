import { describe, expect, it } from 'vitest'
import { zipSync } from 'fflate'
import { compareArchive, validatePageAssets, validateVersion } from './artifacts'
import { releaseConfig } from './release-config'
import extension from '../apps/extension/package.json'
import workspace from '../package.json'

describe('extension versions', () => {
  it('keeps the actual extension and workspace versions aligned', () => {
    validateVersion(extension.version, extension.version, workspace.version)
  })
  it('rejects drift in either the archive or the workspace', () => {
    expect(() => validateVersion('1.2.4', '1.2.3', '1.2.3')).toThrow(/manifest/i)
    expect(() => validateVersion('1.2.3', '1.2.3', '1.2.4')).toThrow(/workspace/i)
  })
  it.each(['0.0.0', '01.2.3', '1.2.3-beta', '1..3', '1.2.3.4.5', '65536.1.0'])(
    'rejects a version Chrome cannot load even when every source says %s',
    (version) => {
      expect(() => validateVersion(version, version, version)).toThrow(/chrome/i)
    },
  )
  it('allows a zero component and the largest Chrome version component', () => {
    validateVersion('1.0.65535', '1.0.65535', '1.0.65535')
  })
})

describe('unpacked release', () => {
  it('requires every file and byte in the tested directory to match the submitted ZIP', () => {
    const a = new Uint8Array([1])
    const b = new Uint8Array([2])
    const files = new Map([
      ['manifest.json', a],
      ['scripts/panel.js', b],
    ])
    compareArchive(zipSync({ 'scripts/panel.js': b, 'manifest.json': a }), files)
    expect(() => compareArchive(zipSync({ 'manifest.json': a }), files)).toThrow(/file list/)
    expect(() =>
      compareArchive(zipSync({ ...Object.fromEntries(files), 'extra.js': a }), files),
    ).toThrow(/file list/)
    expect(() =>
      compareArchive(zipSync({ 'manifest.json': a, 'scripts/panel.js': a }), files),
    ).toThrow(/content differs/)
  })
})

describe('compiled invitation page', () => {
  const id = 'abcdefghijklmnop'.repeat(2)
  const signIn = 'https://room.watch/v1/sign-in'
  const other = 'https://relay.example.invalid/v1/sign-in'
  const store = {
    SAMECOUCH_BUILD: 'store',
    SAMECOUCH_JOIN_ORIGIN: 'https://join.watch',
    SAMECOUCH_RELAY_ORIGIN: 'wss://room.watch',
  }
  const config = releaseConfig({ ...store, SAMECOUCH_EXTENSION_ID: id })
  const preview = releaseConfig({ SAMECOUCH_BUILD: 'preview' })
  const local = releaseConfig({ SAMECOUCH_BUILD: 'local' })
  function assets(url: string, settings = 'Follow host. Follow this series.') {
    const encode = (source: string) => new TextEncoder().encode(source)
    return new Map([
      [
        'index.html',
        encode(
          '<meta name="referrer" content="no-referrer"><a href="/privacy.html">Privacy</a><script src="/join.js"></script>',
        ),
      ],
      [
        'privacy.html',
        encode(
          `<main>Chrome Web Store User Data Policy, including its Limited Use requirements. ${settings}</main>`,
        ),
      ],
      ['_headers', encode("/*\n  Content-Security-Policy: connect-src 'none'")],
      ['_redirects', encode('/j/* /index.html 200')],
      ['join.js', encode('install.href = "' + url + '"')],
    ])
  }
  it('requires the privacy disclosure to be one click from the landing page', () => {
    const files = assets(signIn)
    files.set('privacy.html', new TextEncoder().encode('<main>Privacy</main>'))
    expect(() => validatePageAssets(files, config)).toThrow(/Limited Use/)
    const unlinked = assets(signIn)
    unlinked.set(
      'index.html',
      new TextEncoder().encode('<meta name="referrer" content="no-referrer">'),
    )
    expect(() => validatePageAssets(unlinked, config)).toThrow(/privacy/)
  })
  it.each(['Follow host', 'Follow this series'])(
    'rejects a policy that mentions only %s',
    (setting) => {
      expect(() => validatePageAssets(assets(signIn, setting), config)).toThrow(/Follow/)
    },
  )
  it('checks the actual bundled link against the expected sign-in for each build', () => {
    validatePageAssets(assets(signIn), config)
    expect(() =>
      validatePageAssets(assets('https://chromewebstore.google.com/detail/' + id), config),
    ).toThrow(/listing/)
    validatePageAssets(assets(other), preview)
    validatePageAssets(assets(''), local)
    expect(() => validatePageAssets(assets(signIn), local)).toThrow(/sign-in|listing/i)
    expect(() => validatePageAssets(assets(other), config)).toThrow(/sign-in|listing/i)
    expect(() => validatePageAssets(assets(''), config)).toThrow(/sign-in|listing/i)
    expect(() => validatePageAssets(assets(''), releaseConfig(store))).toThrow(/sign-in|listing/i)
  })
})
