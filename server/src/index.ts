import { existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { createModel } from './models/index.ts'
import { Store } from './store.ts'

const port = 4310
// Before anything else, because starting up ends the runs that a stopped server left behind.
if (!(await isFree(port))) {
  console.error(`Port ${port} is in use. FlagSweep may already be running at http://localhost:${port}`)
  process.exit(1)
}

const root = fileURLToPath(new URL('../../', import.meta.url))
const config = loadConfig(`${root}flagsweep.config.json`)
mkdirSync(`${root}data`, { recursive: true })
const { model, problem } = createModel(config, process.env)

const app = createApp({
  config,
  store: new Store(`${root}data/flagsweep.db`),
  model,
  modelProblem: problem,
  githubToken: process.env.GITHUB_TOKEN || null,
})

const built = `${root}console/dist`
if (existsSync(built)) app.register(fastifyStatic, { root: built })

await app.listen({ port, host: '127.0.0.1' })
console.log(`FlagSweep is ready at http://localhost:${port}${existsSync(built) ? '' : ' (API only: run "npm run dev" for the console)'}`)

function isFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const probe = createServer().once('error', () => done(false))
    probe.listen(port, '127.0.0.1', () => probe.close(() => done(true)))
  })
}
