import type { SoundName } from '../components/sound'

/** A minimal stand-in for Web Audio that records which sources start, and when. */
class FakeAudioContext {
  static instances: FakeAudioContext[] = []
  readonly currentTime = 10
  readonly sampleRate = 8000
  readonly destination = {}
  state: AudioContextState = 'suspended'
  readonly starts: Array<{ kind: string; at: number }> = []
  resumed = 0

  constructor() {
    FakeAudioContext.instances.push(this)
  }

  resume() {
    this.resumed += 1
    this.state = 'running'
    return Promise.resolve()
  }

  private node() {
    const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() })
    const node = { gain: param(), frequency: param(), Q: param(), type: '', buffer: null, connect: (next: unknown) => next ?? node }
    return node
  }

  createGain() {
    return this.node()
  }

  createBiquadFilter() {
    return this.node()
  }

  createBuffer(_channels: number, length: number) {
    const data = new Float32Array(length)
    return { getChannelData: () => data }
  }

  createBufferSource() {
    return { ...this.node(), start: (at: number) => this.starts.push({ kind: 'noise', at }), stop: vi.fn() }
  }

  createOscillator() {
    return { ...this.node(), start: (at: number) => this.starts.push({ kind: 'tone', at }), stop: vi.fn() }
  }
}

async function freshSoundModule() {
  vi.resetModules()
  return import('../components/sound')
}

describe('sound effects', () => {
  beforeEach(() => {
    FakeAudioContext.instances = []
  })
  afterEach(() => vi.unstubAllGlobals())

  it('does nothing without Web Audio', async () => {
    vi.stubGlobal('AudioContext', undefined)
    vi.stubGlobal('webkitAudioContext', undefined)
    const { playSound } = await freshSoundModule()
    expect(() => playSound('win')).not.toThrow()
  })

  it('creates one context lazily, resumes it, and schedules every sound after its delay', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext)
    const { playSound } = await freshSoundModule()
    expect(FakeAudioContext.instances).toHaveLength(0)
    const names: SoundName[] = ['deal', 'flip', 'win', 'lose', 'carry']
    for (const name of names) playSound(name, 0.5)
    expect(FakeAudioContext.instances).toHaveLength(1)
    const [audio] = FakeAudioContext.instances
    expect(audio.resumed).toBe(1)
    expect(audio.starts.length).toBeGreaterThanOrEqual(names.length)
    expect(audio.starts.every(({ at }) => at >= 10.5)).toBe(true)
    expect(audio.starts.filter(({ kind }) => kind === 'noise')).toHaveLength(2)
  })

  it('treats a negative delay as now', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext)
    const { playSound } = await freshSoundModule()
    playSound('deal', -1)
    expect(FakeAudioContext.instances[0].starts[0].at).toBe(10)
  })
})
