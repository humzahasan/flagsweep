import { useStoredState } from './useStoredState.js'

const MIN_WIDTH = 70

export function useColumnWidths(columns) {
  const [saved, setSaved] = useStoredState('orders.widths', {})
  return {
    widthOf: (column) => saved[column.key] ?? column.width,
    resize: (key, width) => setSaved((current) => ({ ...current, [key]: Math.max(MIN_WIDTH, width) })),
  }
}
