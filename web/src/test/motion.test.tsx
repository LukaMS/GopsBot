// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { usePrefersReducedMotion, useTicker } from '../components/motion'

function Ticker({ value, animate }: { readonly value: number; readonly animate: boolean }) {
  return <output>{useTicker(value, animate, 500, 100)}</output>
}

function MotionProbe() {
  return <output>{usePrefersReducedMotion() ? 'reduced' : 'full'}</output>
}

describe('score ticker', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] }))
  afterEach(() => vi.useRealTimers())

  it('jumps straight to the value when not animating', () => {
    const { rerender } = render(<Ticker value={3} animate={false} />)
    rerender(<Ticker value={17} animate={false} />)
    expect(screen.getByRole('status')).toHaveTextContent('17')
  })

  it('counts from the settled value to the new one, after the delay', () => {
    const { rerender } = render(<Ticker value={10} animate={false} />)
    rerender(<Ticker value={30} animate />)
    act(() => vi.advanceTimersByTime(50))
    expect(screen.getByRole('status')).toHaveTextContent('10')
    act(() => vi.advanceTimersByTime(300))
    const midway = Number(screen.getByRole('status').textContent)
    expect(midway).toBeGreaterThan(10)
    expect(midway).toBeLessThan(30)
    act(() => vi.advanceTimersByTime(400))
    expect(screen.getByRole('status')).toHaveTextContent('30')
  })

  it('snaps to the value when the animation is cut short', () => {
    const { rerender } = render(<Ticker value={0} animate={false} />)
    rerender(<Ticker value={25} animate />)
    act(() => vi.advanceTimersByTime(200))
    rerender(<Ticker value={25} animate={false} />)
    expect(screen.getByRole('status')).toHaveTextContent('25')
  })
})

describe('reduced motion', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('follows the media query', () => {
    let listener: (() => void) | null = null
    const query = { matches: true, addEventListener: (_: string, callback: () => void) => (listener = callback), removeEventListener: vi.fn() }
    vi.stubGlobal('matchMedia', vi.fn(() => query))
    render(<MotionProbe />)
    expect(screen.getByRole('status')).toHaveTextContent('reduced')
    query.matches = false
    act(() => listener?.())
    expect(screen.getByRole('status')).toHaveTextContent('full')
  })

  it('assumes full motion without matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined)
    render(<MotionProbe />)
    expect(screen.getByRole('status')).toHaveTextContent('full')
  })
})
