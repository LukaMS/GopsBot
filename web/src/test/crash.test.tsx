// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AboutDialog } from '../components/AboutDialog'
import { CrashGuard } from '../components/CrashScreen'

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => vi.restoreAllMocks())

function Broken(): never {
  throw new Error('broken on purpose')
}

it('shows a way back when the app crashes', () => {
  render(<CrashGuard><Broken /></CrashGuard>)
  expect(screen.getByRole('heading', { name: 'Something went wrong.' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Go to the home page' })).toBeInTheDocument()
  expect(console.error).toHaveBeenCalledWith('The app crashed:', expect.objectContaining({ message: 'broken on purpose' }), expect.any(String))
})

it('stays out of the way otherwise', () => {
  render(<CrashGuard><p>All well</p></CrashGuard>)
  expect(screen.getByText('All well')).toBeInTheDocument()
})

it('says which version this is', () => {
  render(<AboutDialog onClose={() => undefined} />)
  expect(screen.getByRole('dialog', { name: 'About and privacy' })).toHaveTextContent(/Version \d+\.\d+\.\d+/)
})
