import { useEffect, useEffectEvent, type RefObject } from 'react'

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * The last button or link pressed. Safari doesn't focus a button that is clicked, and neither does
 * VoiceOver on an iPhone, so there the focused element doesn't say what opened a dialog.
 */
let pressed: HTMLElement | null = null
document.addEventListener('click', (event) => {
  pressed = event.target instanceof Element ? event.target.closest<HTMLElement>('button, a') : null
}, true)

/**
 * Modal dialog behaviour: focus moves into the dialog, Tab stays inside it, Escape closes it,
 * and focus returns to whatever was focused before it opened.
 */
export function useDialog(
  containerRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  initialFocusRef?: RefObject<HTMLElement | null>,
): void {
  const close = useEffectEvent(onClose)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const previous = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : pressed
    const focusable = () => [...container.querySelectorAll<HTMLElement>(FOCUSABLE)]
    ;(initialFocusRef?.current ?? focusable()[0] ?? container).focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusable()
      if (items.length === 0) {
        event.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || !container.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !container.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      if (previous?.isConnected) previous.focus()
    }
  }, [containerRef, initialFocusRef])
}
