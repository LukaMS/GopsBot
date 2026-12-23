// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Tutorial } from '../components/Tutorial'

function TutorialHarness() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open rules</button>
      {open && <Tutorial onClose={() => setOpen(false)} />}
    </>
  )
}

describe('dialogs', () => {
  it('closes the tutorial with Escape and returns focus to the opener', () => {
    render(<TutorialHarness />)
    const opener = screen.getByRole('button', { name: 'Open rules' })
    opener.focus()
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
  })

  it('keeps Tab focus inside the tutorial', () => {
    render(<Tutorial onClose={() => {}} />)
    const close = screen.getByRole('button', { name: 'Close tutorial' })
    const next = screen.getByRole('button', { name: /next lesson/i })
    expect(close).toHaveFocus()
    next.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(close).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(next).toHaveFocus()
  })

  it('starts a confirmation on the safe choice and reports each action', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const onSecondary = vi.fn()
    render(
      <ConfirmDialog title="Start a new match?" confirmLabel="Forfeit and start" onConfirm={onConfirm} onCancel={onCancel} secondary={{ label: 'Resume instead', onClick: onSecondary }}>
        <p>Details</p>
      </ConfirmDialog>,
    )
    expect(screen.getByRole('alertdialog', { name: 'Start a new match?' })).toHaveAccessibleDescription('Details')
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Resume instead' }))
    fireEvent.click(screen.getByRole('button', { name: 'Forfeit and start' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect([onSecondary, onConfirm, onCancel].map((mock) => mock.mock.calls.length)).toEqual([1, 1, 1])
  })
})
