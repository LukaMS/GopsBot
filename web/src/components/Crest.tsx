import type { ReactNode } from 'react'
import type { Difficulty } from '../game/engine'
import { personaFor } from '../game/personas'

/** The symbol inside each crest: a lone pip, two overlapping rings, a doubled diamond, an eye, an echo. */
function Glyph({ id }: { id: Difficulty }) {
  switch (id) {
    case 'beginner':
      return <path d="M16 9.5 21.5 16 16 22.5 10.5 16Z" />
    case 'casual':
      return (
        <g fill="none" strokeWidth="1.9">
          <circle cx="12.6" cy="16" r="5" />
          <circle cx="19.4" cy="16" r="5" />
        </g>
      )
    case 'skilled':
      return (
        <g>
          <path d="M16 7.5 24.5 16 16 24.5 7.5 16Z" fill="none" strokeWidth="1.9" />
          <path d="M16 12 20 16 16 20 12 16Z" stroke="none" />
        </g>
      )
    case 'expert':
      return (
        <g>
          <path d="M6.5 16C9.5 11.4 12.6 9.5 16 9.5S22.5 11.4 25.5 16C22.5 20.6 19.4 22.5 16 22.5S9.5 20.6 6.5 16Z" fill="none" strokeWidth="1.9" strokeLinejoin="round" />
          <circle cx="16" cy="16" r="2.9" stroke="none" />
        </g>
      )
    case 'adaptive':
      return (
        <g>
          <circle cx="10.5" cy="16" r="2.6" stroke="none" />
          <g fill="none" strokeWidth="1.9">
            <path d="M15.2 11.6a6.2 6.2 0 0 1 0 8.8" />
            <path d="M19.4 8.4a10.6 10.6 0 0 1 0 15.2" />
          </g>
        </g>
      )
  }
}

function Badge({ fill, size, className, children }: { fill: string; size: number; className: string; children: ReactNode }) {
  return (
    <svg
      className={`crest ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="16" cy="16" r="15" fill={fill} stroke="#0e2d27" strokeWidth="1.5" />
      <g fill="#0e2d27" stroke="#0e2d27" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </g>
    </svg>
  )
}

/** A round badge in the rival's accent colour. Decorative: the name always sits next to it in text. */
export function Crest({ difficulty, size = 40, className = '' }: { difficulty: Difficulty; size?: number; className?: string }) {
  return <Badge fill={personaFor(difficulty).accent} size={size} className={className}><Glyph id={difficulty} /></Badge>
}

/** A friend's badge (plan 7.2): a plain figure on card stock, since a person has no persona or colour. */
export function FriendCrest({ size = 40, className = '' }: { size?: number; className?: string }) {
  return (
    <Badge fill="#ece5d5" size={size} className={className}>
      <circle cx="16" cy="12.4" r="3.9" stroke="none" />
      <path d="M8.8 23.4a7.2 6.2 0 0 1 14.4 0Z" stroke="none" />
    </Badge>
  )
}
