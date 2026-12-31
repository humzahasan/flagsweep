export function useFlag<T extends string>(name: T): boolean { return name.length > 0 }
export const isOn = (name: string): boolean => name.length > 0
