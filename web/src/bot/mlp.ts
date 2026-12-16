import type { PrizeOrder, TieRule } from '../game/engine'

/**
 * A pure-TypeScript MLP for the policy/value networks in `.gmlp` files, so the bot needs no
 * inference runtime. The layout is documented in `training/gops_rl/mlp_format.py`; a shared
 * fixture (`contracts/fixtures/mlp-parity.json`) keeps the two implementations in agreement.
 */

export type Architecture = 'tanh' | 'relu-layernorm'

interface Layer {
  readonly weight: Float32Array // (out, in), row-major
  readonly bias: Float32Array
  readonly gain?: Float32Array
  readonly shift?: Float32Array
  readonly inputSize: number
  readonly outputSize: number
}

/** Present on value networks that the bot plays with depth-1 search (see `search.ts`). */
export interface SearchHeader {
  /** What the values measure: `win_loss` is +1/0/-1, `margin` the final margin / 91, `mixed` both. */
  readonly reward: 'win_loss' | 'margin' | 'mixed'
  readonly deckSize: number
  /** The tie rule the values were trained for (plan 6.7); `carry` when absent. */
  readonly ties?: TieRule
  /** `open` for an open-hand model (plan 6.7), which reads v3 observations and has no openings; `hidden` when absent. */
  readonly prizeOrder?: PrizeOrder
  /** Round-1 strategy over bids 1-13 for each first prize (row p - 1 for prize p), precomputed in Python. */
  readonly openings: readonly (readonly number[])[]
  readonly openingValues?: readonly number[]
  /**
   * Plan 2.2: from `cards` cards per hand the bot plays the exact equilibrium of the rest of the
   * game (`endgame.ts`). `tiebreak` adds tiebreak x margin / 91 to the final reward, so equal
   * win/loss outcomes are settled by the margin.
   */
  readonly endgame?: { readonly cards: number; readonly tiebreak: number }
  /** Plan 2.3: the Expert exploits weak play on top of the search (`exploit.ts`). */
  readonly exploit?: ExploitHeader
  /** The 13 round-1 payoff matrices (row p - 1 for prize p; own bids x rival bids), which the Expert needs to exploit from the first bid. */
  readonly openingMatrices?: readonly (readonly (readonly number[])[])[]
}

/** One way the opponent model thinks the rival might bid (`Hypothesis` in `training/gops_rl/exploit.py`). */
export interface Hypothesis {
  readonly kind: 'value' | 'rank' | 'uniform' | 'equilibrium'
  readonly prior: number
  readonly prizeWeight: number
  readonly carryWeight: number
  readonly offset: number
  readonly noise: number
}

/** Settings of the Expert's safe exploitation (plan 2.6). */
export interface ExploitHeader {
  /** The weight p of the restricted Nash response: 0 is the equilibrium, 1 the best response to the model. */
  readonly exploitation: number
  /** The risk budget each match starts with, in win/loss value; null means no limit. */
  readonly safety: number | null
  /** Fractions of `exploitation` tried in turn, most exploiting first. */
  readonly levels: readonly number[]
  /** Every hypothesis predicts a uniformly random card with this probability. */
  readonly lapse: number
  readonly hypotheses: readonly Hypothesis[]
}

/** The `play` block of a policy model: sample at `temperature`, mixed with a persona (`tiers.ts`). */
export interface PlayHeader {
  readonly temperature: number
  /** `offset` (plan 6.12) shifts the aim; a file without one aims at the prize. */
  readonly persona?: { readonly noise: number; readonly carryWeight: number; readonly waste: number; readonly wasteCards: number; readonly offset?: number }
  readonly personaWeight?: number
}

export interface MlpHeader {
  readonly formatVersion: number
  readonly architecture: Architecture
  readonly observationSize: number
  readonly observationVersion: number
  readonly actionSize: number
  readonly hiddenSize: number
  readonly hiddenLayers: number
  readonly layerNormEps: number
  readonly search?: SearchHeader
  readonly play?: PlayHeader
}

export interface MlpOutput {
  readonly logits: Float32Array
  readonly value: number
}

const MAGIC = [0x47, 0x4d, 0x4c, 0x50] // "GMLP"

/** A layer's weights widened to float64 for the batched pass, so the inner loops read one array type. */
interface WideLayer {
  readonly weight: Float64Array
  readonly bias: Float64Array
  readonly gain?: Float64Array
  readonly shift?: Float64Array
  readonly inputSize: number
  readonly outputSize: number
}

function widen(layer: Layer): WideLayer {
  return {
    inputSize: layer.inputSize,
    outputSize: layer.outputSize,
    weight: Float64Array.from(layer.weight),
    bias: Float64Array.from(layer.bias),
    gain: layer.gain && Float64Array.from(layer.gain),
    shift: layer.shift && Float64Array.from(layer.shift),
  }
}

export class Mlp {
  private readonly buffers: Float32Array[]

  constructor(
    readonly header: MlpHeader,
    private readonly layers: readonly Layer[],
    private readonly policy: Layer,
    private readonly valueHead: Layer,
  ) {
    this.buffers = layers.map((layer) => new Float32Array(layer.outputSize))
  }

  get observationSize(): number {
    return this.header.observationSize
  }

  get observationVersion(): number {
    return this.header.observationVersion
  }

  /** Run one observation. The returned logits are a fresh array. */
  forward(observation: ArrayLike<number>): MlpOutput {
    if (observation.length !== this.header.observationSize) {
      throw new Error(`The model expects ${this.header.observationSize} inputs but got ${observation.length}.`)
    }
    let input: ArrayLike<number> = observation
    this.layers.forEach((layer, index) => {
      const output = this.buffers[index]
      affine(layer, input, output)
      if (this.header.architecture === 'tanh') {
        for (let i = 0; i < output.length; i += 1) output[i] = Math.tanh(output[i])
      } else {
        layerNormRelu(layer, output, this.header.layerNormEps)
      }
      input = output
    })
    const logits = new Float32Array(this.policy.outputSize)
    affine(this.policy, input, logits)
    const value = new Float32Array(1)
    affine(this.valueHead, input, value)
    return { logits, value: value[0] }
  }

  private wide: { layers: WideLayer[]; value: WideLayer } | null = null
  private scratch: [Float64Array, Float64Array] = [new Float64Array(0), new Float64Array(0)]

  /**
   * Value-head outputs for `count` observations stored row after row in `observations`. This is
   * the search bot's hot loop (up to 1,584 positions through a 256x3 net per decision), so it
   * runs whole layers as register-blocked matrix products in float64.
   */
  values(observations: Float64Array, count: number): Float64Array {
    const size = this.header.observationSize
    if (observations.length < count * size) throw new Error(`Expected ${count} observations of ${size} features.`)
    if (!this.wide) this.wide = { layers: this.layers.map(widen), value: widen(this.valueHead) }
    const needed = count * this.header.hiddenSize
    if (this.scratch[0].length < needed) this.scratch = [new Float64Array(needed), new Float64Array(needed)]
    let input = observations
    this.wide.layers.forEach((layer, index) => {
      const output = this.scratch[index % 2]
      denseBatch(layer, input, count, output)
      const width = layer.outputSize
      if (this.header.architecture === 'tanh') {
        // tanh(x) = 1 - 2 / (e^2x + 1): within 4e-16 of Math.tanh and about a third faster in V8.
        for (let i = 0, end = count * width; i < end; i += 1) output[i] = 1 - 2 / (Math.exp(2 * output[i]) + 1)
      } else {
        for (let row = 0; row < count; row += 1) layerNormReluRow(layer, output, row * width, this.header.layerNormEps)
      }
      input = output
    })
    const { weight, bias, inputSize } = this.wide.value
    const values = new Float64Array(count)
    for (let row = 0; row < count; row += 1) {
      let sum = 0
      const base = row * inputSize
      for (let i = 0; i < inputSize; i += 1) sum += input[base + i] * weight[i]
      values[row] = sum + bias[0]
    }
    return values
  }
}

/**
 * output[r][o] = bias[o] + sum_i input[r][i] * weight[o][i] for `count` rows, two rows by four
 * outputs at a time so each loaded value is used several times (about 3x the naive loop in V8).
 */
function denseBatch(layer: WideLayer, input: Float64Array, count: number, output: Float64Array): void {
  const { weight, bias, inputSize: n, outputSize: m } = layer
  const evenRows = count - (count % 2)
  const blockedOutputs = m - (m % 4)
  for (let r = 0; r < evenRows; r += 2) {
    const x0 = r * n
    const x1 = x0 + n
    const y0 = r * m
    const y1 = y0 + m
    for (let o = 0; o < blockedOutputs; o += 4) {
      const w0 = o * n
      const w1 = w0 + n
      const w2 = w1 + n
      const w3 = w2 + n
      let s00 = 0, s01 = 0, s02 = 0, s03 = 0, s10 = 0, s11 = 0, s12 = 0, s13 = 0
      for (let i = 0; i < n; i += 1) {
        const a0 = input[x0 + i]
        const a1 = input[x1 + i]
        const c0 = weight[w0 + i]
        const c1 = weight[w1 + i]
        const c2 = weight[w2 + i]
        const c3 = weight[w3 + i]
        s00 += a0 * c0
        s01 += a0 * c1
        s02 += a0 * c2
        s03 += a0 * c3
        s10 += a1 * c0
        s11 += a1 * c1
        s12 += a1 * c2
        s13 += a1 * c3
      }
      output[y0 + o] = s00 + bias[o]
      output[y0 + o + 1] = s01 + bias[o + 1]
      output[y0 + o + 2] = s02 + bias[o + 2]
      output[y0 + o + 3] = s03 + bias[o + 3]
      output[y1 + o] = s10 + bias[o]
      output[y1 + o + 1] = s11 + bias[o + 1]
      output[y1 + o + 2] = s12 + bias[o + 2]
      output[y1 + o + 3] = s13 + bias[o + 3]
    }
  }
  // Leftover outputs of the paired rows, then a possible last unpaired row.
  for (let r = 0; r < count; r += 1) {
    const start = r < evenRows ? blockedOutputs : 0
    const x = r * n
    for (let o = start; o < m; o += 1) {
      let sum = 0
      const w = o * n
      for (let i = 0; i < n; i += 1) sum += input[x + i] * weight[w + i]
      output[r * m + o] = sum + bias[o]
    }
  }
}

function layerNormReluRow(layer: WideLayer, values: Float64Array, offset: number, eps: number): void {
  const { gain, shift, outputSize: size } = layer
  if (!gain || !shift) throw new Error('The model is missing its LayerNorm weights.')
  let mean = 0
  for (let i = 0; i < size; i += 1) mean += values[offset + i]
  mean /= size
  let variance = 0
  for (let i = 0; i < size; i += 1) variance += (values[offset + i] - mean) ** 2
  variance /= size
  const scale = 1 / Math.sqrt(variance + eps)
  for (let i = 0; i < size; i += 1) {
    values[offset + i] = Math.max(0, (values[offset + i] - mean) * scale * gain[i] + shift[i])
  }
}

function affine(layer: Layer, input: ArrayLike<number>, output: Float32Array): void {
  const { weight, bias, inputSize, outputSize } = layer
  for (let row = 0; row < outputSize; row += 1) {
    let sum = 0
    const base = row * inputSize
    for (let column = 0; column < inputSize; column += 1) sum += weight[base + column] * input[column]
    output[row] = sum + bias[row]
  }
}

function layerNormRelu(layer: Layer, values: Float32Array, eps: number): void {
  const { gain, shift } = layer
  if (!gain || !shift) throw new Error('The model is missing its LayerNorm weights.')
  const size = values.length
  let mean = 0
  for (let i = 0; i < size; i += 1) mean += values[i]
  mean /= size
  let variance = 0
  for (let i = 0; i < size; i += 1) variance += (values[i] - mean) ** 2
  variance /= size
  const scale = 1 / Math.sqrt(variance + eps)
  for (let i = 0; i < size; i += 1) {
    values[i] = Math.max(0, (values[i] - mean) * scale * gain[i] + shift[i])
  }
}

export function parseMlp(data: ArrayBuffer): Mlp {
  const bytes = new Uint8Array(data)
  if (bytes.length < 8 || MAGIC.some((byte, index) => bytes[index] !== byte)) {
    throw new Error('The policy file is not a GOPS model.')
  }
  const view = new DataView(data)
  const headerLength = view.getUint32(4, true)
  const weightsOffset = 8 + headerLength
  if (weightsOffset > bytes.length || weightsOffset % 4 !== 0) throw new Error('The policy file is damaged.')
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, weightsOffset))) as MlpHeader
  if (header.formatVersion !== 1) throw new Error(`Unsupported model format ${header.formatVersion}.`)
  if (header.architecture !== 'tanh' && header.architecture !== 'relu-layernorm') {
    throw new Error(`Unknown model architecture ${String(header.architecture)}.`)
  }
  // Copy to an aligned buffer: the weights are little-endian float32 like every browser platform.
  const floats = new Float32Array((bytes.length - weightsOffset) / 4)
  for (let i = 0; i < floats.length; i += 1) floats[i] = view.getFloat32(weightsOffset + 4 * i, true)
  let cursor = 0
  const take = (count: number): Float32Array => {
    if (cursor + count > floats.length) throw new Error('The policy file is truncated.')
    const slice = floats.subarray(cursor, cursor + count)
    cursor += count
    return slice
  }
  const linear = (inputSize: number, outputSize: number): Layer => ({
    inputSize,
    outputSize,
    weight: take(inputSize * outputSize),
    bias: take(outputSize),
  })
  const layers: Layer[] = []
  let width = header.observationSize
  for (let index = 0; index < header.hiddenLayers; index += 1) {
    const base = linear(width, header.hiddenSize)
    layers.push(
      header.architecture === 'relu-layernorm'
        ? { ...base, gain: take(header.hiddenSize), shift: take(header.hiddenSize) }
        : base,
    )
    width = header.hiddenSize
  }
  const policy = linear(width, header.actionSize)
  const valueHead = linear(width, 1)
  if (cursor !== floats.length) throw new Error('The policy file has unexpected extra data.')
  return new Mlp(header, layers, policy, valueHead)
}
