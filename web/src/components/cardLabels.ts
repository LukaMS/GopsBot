import { createContext, useContext } from 'react'
import { rankLabel, type CardLabelStyle, type Rank } from '../game/engine'

/** The player's chosen card-label style, provided once at the top of the app. */
export const CardLabelContext = createContext<CardLabelStyle>('faces')

/** Label cards the way the player chose: ``A … K`` or ``1 … 13``. */
export function useRankLabel(): (rank: Rank) => string {
  const style = useContext(CardLabelContext)
  return (rank) => rankLabel(rank, style)
}
