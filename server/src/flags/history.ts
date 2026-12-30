import type { Config } from '../config.ts'
import type { FlagRecord } from '../types.ts'
import type { FlagReader } from './reader.ts'

export async function gitDates(_config: Config, _reader: FlagReader, _records: FlagRecord[], _now: Date): Promise<Map<string, Date>> {
  return new Map()
}
