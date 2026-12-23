// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { Tutorial } from '../components/Tutorial'

describe('tutorial', () => {
  it('walks through all three lessons', () => {
    const onClose = vi.fn()
    render(<Tutorial onClose={onClose} />)
    expect(screen.getByRole('heading', { name: 'A prize turns up' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByRole('heading', { name: 'You both bid' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByRole('heading', { name: 'The higher bid wins' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})

