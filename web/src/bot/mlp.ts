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

export interface MlpHeader {
  readonly formatVersion: number
  readonly architecture: Architecture
  readonly observationSize: number
  readonly observationVersion: number
  readonly actionSize: number
  readonly hiddenSize: number
  readonly hiddenLayers: number
  readonly layerNormEps: number
}

export interface MlpOutput {
  readonly logits: Float32Array
  readonly value: number
}

const MAGIC = [0x47, 0x4d, 0x4c, 0x50] // "GMLP"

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
