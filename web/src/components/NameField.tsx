import { useId } from 'react'
import { NAME_LIMIT } from '../net/protocol'

/** The name a friend will see across the table. Left empty, the seat's own name is used. */
export function NameField({ value, onChange }: { readonly value: string; readonly onChange: (value: string) => void }) {
  const id = useId()
  return (
    <div className="friend-field">
      <label htmlFor={id}>Your name</label>
      <input id={id} type="text" value={value} maxLength={NAME_LIMIT} autoComplete="nickname" spellCheck={false} placeholder="What your friend sees" onChange={(event) => onChange(event.target.value)} />
    </div>
  )
}
