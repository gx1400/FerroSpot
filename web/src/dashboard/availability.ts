// Which optional cards this hotspot can show now (#296 part B): each card's
// `needs` (dashboard/layout.ts) checked against what the hotspot offers. A
// card that isn't available isn't drawn or offered, and keeps its slot.
import { useMemo } from 'react'
import { useSkyCardOffered } from '../gps/gps.ts'
import { availableCards, type CardId, type Features } from './layout.ts'

/** What the hotspot offers, as far as the cards care. */
export function useFeatures(): Features {
  const skyCard = useSkyCardOffered()
  return useMemo(() => ({ 'gps.sky_card': skyCard }), [skyCard])
}

/** The cards that can be shown now, in the default order. */
export function useAvailableCards(): CardId[] {
  const features = useFeatures()
  return useMemo(() => availableCards(features), [features])
}
