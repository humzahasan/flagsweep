import { useFlag } from '../flags.js'
export const noDate = () => useFlag('no-date') && useFlag('kill-payments')
