import Fastify, { type FastifyInstance } from 'fastify'
import type { Timeouts } from './agent/loop.ts'
import type { Config } from './config.ts'
import { Evals } from './evals/runner.ts'
import { listFlags } from './flags/index.ts'
import type { ModelClient } from './models/client.ts'
import { Runner } from './runner.ts'
import { withoutDiff, type Store } from './store.ts'
import type { LiveMessage, Run, RunDetail, Settings } from './types.ts'

export type Deps = {
  config: Config
  store: Store
  model: ModelClient | null
  /** Why there is no model, in words for the person using the console. */
  modelProblem?: string | null
  githubToken?: string | null
  /** Tests and evals set this, so an age never changes with the calendar. */
  now?: () => Date
  timeouts?: Timeouts
}

/** Shown to the person as it is written, so say what to do next. */
export class UserError extends Error {
  readonly statusCode: number
  constructor(message: string, statusCode = 400) {
    super(message)
    this.statusCode = statusCode
  }
}

export function createApp(deps: Deps): FastifyInstance {
  const { config, store } = deps
  const app = Fastify()
  const runner = new Runner(deps)
  const evals = new Evals(deps)

  // The server can push code, so other websites open in the same browser must not be able to use it.
  app.addHook('onRequest', async (request) => {
    const host = request.headers.host ?? ''
    if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) throw new UserError('Open FlagSweep on localhost', 403)
    const { origin } = request.headers
    if (request.method !== 'GET' && origin && new URL(origin).host !== host) throw new UserError('Requests from other sites are blocked', 403)
  })

  app.setErrorHandler((error, _request, reply) => {
    const known = error instanceof UserError || (error as { statusCode?: number }).statusCode === 400
    if (!known) console.error(error)
    const status = (error as { statusCode?: number }).statusCode ?? 500
    reply.status(status).send({ error: known ? (error as Error).message : 'Something went wrong in the server. Its log has the details.' })
  })

  app.get('/api/settings', async (): Promise<Settings> => ({
    model: deps.model?.id ?? null,
    modelProblem: deps.model ? null : (deps.modelProblem ?? 'No model is set up'),
    limits: config.limits,
    baseBranch: config.baseBranch,
    canOpenPullRequests: Boolean(deps.githubToken),
  }))

  app.get('/api/runs', async (): Promise<Run[]> => store.runs())

  app.get<{ Params: { id: string } }>('/api/runs/:id', async (request): Promise<RunDetail> => {
    const run = store.run(request.params.id)
    if (!run) throw new UserError('There is no run with this id', 404)
    return { run, events: store.events({ runId: run.id }) }
  })

  app.post<{ Body: { flag: string } }>(
    '/api/runs',
    { schema: { body: { type: 'object', required: ['flag'], properties: { flag: { type: 'string', minLength: 1 } } } } },
    async (request, reply): Promise<Run> => {
      reply.status(201)
      return runner.start(request.body.flag)
    },
  )
  app.get('/api/flags', () => listFlags(config, deps.now?.() ?? new Date()))

  app.get('/api/evals', async () => evals.report())
  app.post('/api/evals', async (_request, reply) => {
    evals.start()
    reply.status(202)
    return evals.report()
  })

  // One stream for the whole console. The browser sends the last id it saw when it reconnects.
  app.get<{ Querystring: { after?: string } }>('/api/live', (request, reply) => {
    const after = Number(request.headers['last-event-id'] ?? request.query.after ?? store.lastEventId())
    reply.hijack()
    const out = reply.raw
    out.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    const send = (message: LiveMessage) => out.write(`id: ${message.event.id}\ndata: ${JSON.stringify(message)}\n\n`)
    out.write('retry: 1000\n\n')
    for (const event of store.events({ after })) send({ event, run: withoutDiff(store.run(event.runId)!) })
    const stop = store.onMessage((message) => message.run.kind !== 'eval' && send(message))
    const beat = setInterval(() => out.write(': still here\n\n'), 20_000)
    request.raw.on('close', () => {
      stop()
      clearInterval(beat)
    })
  })

  return app
}
