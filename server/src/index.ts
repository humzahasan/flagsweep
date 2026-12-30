import { existsSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { createModel } from './models/index.ts'
import { Store } from './store.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const config = loadConfig(process.env.FLAGSWEEP_CONFIG ?? `${root}flagsweep.config.json`)
mkdirSync(`${root}data`, { recursive: true })
const { model, problem } = createModel(config, process.env)

const app = createApp({
  config,
  store: new Store(`${root}data/flagsweep.db`),
  model,
  modelProblem: problem,
  githubToken: process.env.GITHUB_TOKEN || null,
  githubApi: process.env.GITHUB_API_URL || undefined,
})

const built = `${root}console/dist`
if (existsSync(built)) app.register(fastifyStatic, { root: built })

const port = Number(process.env.PORT ?? 4310)
await app.listen({ port, host: '127.0.0.1' })
console.log(`FlagSweep is ready at http://localhost:${port}${existsSync(built) ? '' : ' (API only: run "npm run dev" for the console)'}`)
