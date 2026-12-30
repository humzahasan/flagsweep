import { afterEach, expect, test } from 'vitest'
import { createApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { scriptedModel } from '../src/models/scripted.ts'
import { Store } from '../src/store.ts'

const config = loadConfig(new URL('../../flagsweep.config.json', import.meta.url).pathname, {})
const stores: Store[] = []
const open = (over = {}) => {
  const store = new Store(':memory:')
  stores.push(store)
  return createApp({ config, store, model: scriptedModel([]), ...over })
}
afterEach(() => stores.splice(0).forEach((s) => s.close()))

test('settings name the model and never hold a key', async () => {
  const response = await open({ githubToken: 'secret-token' }).inject('/api/settings')
  expect(response.json()).toMatchObject({ model: 'scripted:test', modelProblem: null })
  expect(response.body).not.toContain('secret-token')
})

test('settings say why runs cannot start when there is no model', async () => {
  const response = await open({ model: null, modelProblem: 'GEMINI_API_KEY is not set' }).inject('/api/settings')
  expect(response.json()).toMatchObject({ model: null, modelProblem: 'GEMINI_API_KEY is not set' })
})

test('another website cannot use the server through the browser', async () => {
  const app = open()
  const otherSite = await app.inject({ method: 'POST', url: '/api/runs', headers: { host: 'localhost:4310', origin: 'https://evil.example' } })
  expect(otherSite.statusCode).toBe(403)
  // What a browser sends from a sandboxed frame or a local file.
  const hidden = await app.inject({ method: 'POST', url: '/api/runs', headers: { host: 'localhost:4310', origin: 'null' } })
  expect(hidden.statusCode).toBe(403)
  const otherName = await app.inject({ url: '/api/settings', headers: { host: 'evil.example' } })
  expect(otherName.statusCode).toBe(403)
})
