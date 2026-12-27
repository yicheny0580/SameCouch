import { expect, it } from 'vitest'
import { releaseVersion } from './release-plan'

it('releases only a version increase or an explicit matching retry', () => {
  expect(releaseVersion('0.1.3')).toBe('')
  expect(releaseVersion('0.1.3', '0.1.3')).toBe('')
  expect(releaseVersion('0.1.3', '0.1.2')).toBe('0.1.3')
  expect(releaseVersion('0.10.0', '0.9.9')).toBe('0.10.0')
  expect(releaseVersion('1.0.0', '0.99.0')).toBe('1.0.0')
  expect(releaseVersion('0.1.3', undefined, '0.1.3')).toBe('0.1.3')
  expect(() => releaseVersion('0.1.3', '0.1.4')).toThrow(/increase/)
  expect(() => releaseVersion('0.1.3', undefined, '0.1.2')).toThrow(/current/)
  expect(() => releaseVersion('0.1.3', undefined, 'v0.1.3')).toThrow(/current/)
})
