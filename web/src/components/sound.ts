/**
 * Subtle table sounds, synthesized with the Web Audio API so there are no audio files to load.
 * Everything is quiet (a master gain of 0.3 over envelopes that peak below 0.4) and short.
 * The audio context is created lazily on the first sound, which always follows a tap or key
 * press, so browsers' autoplay rules are satisfied. Without Web Audio every call is a no-op.
 */

export type SoundName = 'deal' | 'flip' | 'win' | 'lose' | 'carry'

type AudioContextConstructor = new () => AudioContext

let context: AudioContext | null = null
let master: GainNode | null = null
let noise: AudioBuffer | null = null

function audio(): { context: AudioContext; master: GainNode } | null {
  if (!context) {
    const scope = globalThis as unknown as { AudioContext?: AudioContextConstructor; webkitAudioContext?: AudioContextConstructor }
    const Constructor = scope.AudioContext ?? scope.webkitAudioContext
    if (!Constructor) return null
    try {
      context = new Constructor()
    } catch {
      return null
    }
    master = context.createGain()
    master.gain.value = 0.3
    master.connect(context.destination)
  }
  if (context.state === 'suspended') void context.resume()
  return { context, master: master! }
}

function noiseBuffer(audioContext: AudioContext): AudioBuffer {
  if (!noise) {
    noise = audioContext.createBuffer(1, Math.floor(audioContext.sampleRate * 0.25), audioContext.sampleRate)
    const samples = noise.getChannelData(0)
    for (let index = 0; index < samples.length; index += 1) samples[index] = Math.random() * 2 - 1
  }
  return noise
}

/** A filtered noise burst: the swish of a card or the snap of one turning over. */
function burst(audioContext: AudioContext, output: AudioNode, start: number, duration: number, peak: number, from: number, to: number, type: BiquadFilterType) {
  const source = audioContext.createBufferSource()
  source.buffer = noiseBuffer(audioContext)
  const filter = audioContext.createBiquadFilter()
  filter.type = type
  filter.Q.value = 0.9
  filter.frequency.setValueAtTime(from, start)
  filter.frequency.exponentialRampToValueAtTime(to, start + duration)
  const gain = audioContext.createGain()
  gain.gain.setValueAtTime(0.0001, start)
  gain.gain.exponentialRampToValueAtTime(peak, start + Math.min(0.012, duration / 3))
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)
  source.connect(filter).connect(gain).connect(output)
  source.start(start)
  source.stop(start + duration + 0.02)
}

/** A soft bell-like tone with a quick attack and an exponential tail. */
function tone(audioContext: AudioContext, output: AudioNode, start: number, frequency: number, duration: number, peak: number, type: OscillatorType = 'sine') {
  const oscillator = audioContext.createOscillator()
  oscillator.type = type
  oscillator.frequency.setValueAtTime(frequency, start)
  const gain = audioContext.createGain()
  gain.gain.setValueAtTime(0.0001, start)
  gain.gain.exponentialRampToValueAtTime(peak, start + 0.01)
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)
  oscillator.connect(gain).connect(output)
  oscillator.start(start)
  oscillator.stop(start + duration + 0.02)
}

const SOUNDS: Record<SoundName, (audioContext: AudioContext, output: AudioNode, start: number) => void> = {
  // A card sliding off the deck.
  deal: (audioContext, output, start) => burst(audioContext, output, start, 0.11, 0.35, 2600, 900, 'bandpass'),
  // Both bids snapping face up.
  flip: (audioContext, output, start) => {
    burst(audioContext, output, start, 0.045, 0.4, 4200, 2400, 'highpass')
    tone(audioContext, output, start, 1150, 0.05, 0.05, 'triangle')
  },
  // You take the pot: a rising two-note chime.
  win: (audioContext, output, start) => {
    tone(audioContext, output, start, 659.25, 0.32, 0.22)
    tone(audioContext, output, start + 0.09, 987.77, 0.42, 0.2)
  },
  // The bot takes it: one low, short note.
  lose: (audioContext, output, start) => tone(audioContext, output, start, 293.66, 0.3, 0.14),
  // A tie: two quick chip clinks as the pot carries.
  carry: (audioContext, output, start) => {
    tone(audioContext, output, start, 1568, 0.09, 0.09, 'triangle')
    tone(audioContext, output, start + 0.07, 2093, 0.12, 0.08, 'triangle')
  },
}

/** Play ``name`` after ``delaySeconds``; silently does nothing where Web Audio is unavailable. */
export function playSound(name: SoundName, delaySeconds = 0): void {
  const target = audio()
  if (!target) return
  try {
    SOUNDS[name](target.context, target.master, target.context.currentTime + Math.max(0, delaySeconds))
  } catch {
    // Audio is decoration; never let it break the game.
  }
}
