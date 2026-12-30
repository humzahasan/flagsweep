import Fastify, { type FastifyInstance } from 'fastify'
import type { Timeouts } from './agent/loop.ts'
import type { Config } from './config.ts'
import { Evals } from './evals/runner.ts'
import { listFlags } from './flags/index.ts'
import type { ModelClient } from './models/client.ts'
import { Reviewer } from './review/review.ts'
import { Runner } from './runner.ts'
import { withoutDiff, type Store } from './store.ts'
import type { FlagsView, LiveMessage, Run, RunDetail, Settings, SweepStatus } from './types.ts'

export type Deps = {
  config: Config
  store: Store
  model: ModelClient | null
  /** Why there is no model, in words for the person using the console. */
  modelProblem?: string | null
  githubToken?: string | null
  /** The address of the GitHub API. */
  githubApi?: string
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
  const reviewer = new Reviewer(deps)
  const evals = new Evals(deps)

  // The server can push code, so other websites open in the same browser must not be able to use it.
  app.addHook('onRequest', async (request) => {
    const host = request.headers.host ?? ''
    if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) throw new UserError('Open FlagSweep on localhost', 403)
    const { origin } = request.headers
    const sameSite = !origin || origin === `http://${host}`
    if (request.method !== 'GET' && !sameSite) throw new UserError('Requests from other sites are blocked', 403)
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
    canOpenPullRequests: await reviewer.canOpenPullRequests(),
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
  app.get('/api/flags', async (): Promise<FlagsView> => {
    const list = await listFlags(config, deps.now?.() ?? new Date())
    return { ...list, sweepable: await runner.sweepable(list) }
  })

  app.post('/api/runs/unused', async (_request, reply): Promise<Run> => {
    reply.status(201)
    return runner.startUnused()
  })

  app.get('/api/sweep', async (): Promise<SweepStatus | null> => runner.latestSweep())
  app.post('/api/sweep', async (_request, reply): Promise<SweepStatus> => {
    reply.status(201)
    return runner.startSweep()
  })
  app.post('/api/sweep/pause', async (): Promise<SweepStatus> => runner.pauseSweep())
  app.post('/api/sweep/continue', async (): Promise<SweepStatus> => runner.continueSweep())

  app.post<{ Params: { id: string } }>('/api/runs/:id/approve', async (request): Promise<Run> => reviewer.approve(request.params.id))

  app.post<{ Params: { id: string }; Body: { reason?: string } | null }>('/api/runs/:id/reject', async (request): Promise<Run> =>
    reviewer.reject(request.params.id, String(request.body?.reason ?? '')))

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
