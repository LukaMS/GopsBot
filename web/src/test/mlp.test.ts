import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import fixture from '../../../contracts/fixtures/mlp-parity.json'
import observations from '../../../contracts/fixtures/observation-v2.json'
import { parseMlp } from '../bot/mlp'
import type { ModelManifest } from '../bot/types'

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

describe('pure-TS MLP', () => {
  for (const sample of fixture.cases) {
    it(`matches PyTorch to ${fixture.tolerance} on ${sample.name}`, () => {
      const model = parseMlp(toArrayBuffer(Uint8Array.from(atob(sample.file), (char) => char.charCodeAt(0))))
      expect(model.header.architecture).toBe(sample.architecture)
      expect(model.observationVersion).toBe(sample.observationVersion)
      sample.inputs.forEach((input, row) => {
        const { logits, value } = model.forward(input)
        expect(logits).toHaveLength(13)
        logits.forEach((logit, column) => expect(Math.abs(logit - sample.logits[row][column])).toBeLessThan(fixture.tolerance))
        expect(Math.abs(value - sample.values[row])).toBeLessThan(fixture.tolerance)
      })
    })
  }

  it('rejects files that are not models, are cut short or have the wrong input width', () => {
    const bytes = Uint8Array.from(atob(fixture.cases[0].file), (char) => char.charCodeAt(0))
    expect(() => parseMlp(toArrayBuffer(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])))).toThrow(/not a GOPS model/)
    expect(() => parseMlp(toArrayBuffer(bytes.subarray(0, bytes.length - 4)))).toThrow(/truncated/)
    expect(() => parseMlp(toArrayBuffer(Uint8Array.from([...bytes, 0, 0, 0, 0])))).toThrow(/extra data/)
    expect(() => parseMlp(toArrayBuffer(bytes)).forward([0, 1])).toThrow(/expects 56 inputs/)
  })
})

describe('v1 release models (shipped until plan 2.3, kept in training/releases/v1-gmlp)', () => {
  const directory = resolve(__dirname, '../../../training/releases/v1-gmlp')
  const manifest = JSON.parse(readFileSync(resolve(directory, 'manifest.json'), 'utf-8')) as ModelManifest

  it('lists four tiers whose files match their checksums, widths and versions', () => {
    expect(manifest.models.map((entry) => entry.difficulty)).toEqual(['beginner', 'casual', 'skilled', 'expert'])
    for (const entry of manifest.models) {
      const bytes = readFileSync(resolve(directory, entry.file))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256)
      const model = parseMlp(toArrayBuffer(bytes))
      expect(model.observationSize).toBe(entry.observationSize)
      expect(model.observationVersion).toBe(entry.observationVersion)
    }
  })

  it('plays a whole seed-42 match with finite logits', () => {
    const expert = manifest.models.find((entry) => entry.difficulty === 'expert')!
    const model = parseMlp(toArrayBuffer(readFileSync(resolve(directory, expert.file))))
    for (const round of observations.rounds) {
      const { logits, value } = model.forward(round.bot[`v${expert.observationVersion}` as 'v1'])
      expect([...logits, value].every(Number.isFinite)).toBe(true)
    }
  })
})
