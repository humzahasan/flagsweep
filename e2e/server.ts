// The real server and console, with a scripted model and a small app in a throwaway git repo.
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import { createApp } from '../server/src/app.ts'
import { loadConfig } from '../server/src/config.ts'
import { finish, goodRun, smallApp, today, writeFiles } from '../server/test/small-app.ts'
import { scriptedModel } from '../server/src/models/scripted.ts'
import { Store } from '../server/src/store.ts'

const target = process.env.E2E_TARGET!
writeFiles(target, smallApp, { git: true })

const app = createApp({
  config: { ...loadConfig(fileURLToPath(new URL('../flagsweep.config.json', import.meta.url)), {}), target },
  store: new Store(':memory:'),
  // Each run plays the removal of new-table from its own start. The other flags are left alone.
  model: scriptedModel(({ messages }) => {
    const isNewTable = (messages[0] as { text: string }).text.includes('"new-table"')
    const turn = messages.filter((m) => m.role === 'assistant').length
    return isNewTable ? (goodRun as Exclude<typeof goodRun, Function>)[turn]! : finish('leave', 'Still in use.')
  }),
  now: () => today,
})
app.register(fastifyStatic, { root: fileURLToPath(new URL('../console/dist', import.meta.url)) })
await app.listen({ port: Number(process.env.PORT), host: '127.0.0.1' })
