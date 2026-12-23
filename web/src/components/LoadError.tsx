interface LoadErrorProps {
  /** The rival that couldn't be loaded. */
  readonly name: string
  readonly onRetry?: () => void
}

/** Shown when a rival's files don't arrive. The technical reason is in the console. */
export function LoadError({ name, onRetry }: LoadErrorProps) {
  return (
    <div className="model-error" role="alert">
      <p><strong>{name} couldn’t be loaded.</strong> Check your connection and try again.</p>
      {onRetry && <button type="button" onClick={onRetry}>Try again</button>}
    </div>
  )
}
