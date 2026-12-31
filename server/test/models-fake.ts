// A tiny local server that answers like each provider's API does, and keeps what it was sent.
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'

export type Answer = { status?: number; headers?: Record<string, string>; body?: unknown; sse?: object[]; hang?: boolean }

export async function fakeServer() {
  const requests: { path: string; headers: IncomingHttpHeaders; body: any }[] = []
  const answers: Answer[] = []
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    requests.push({ path: request.url!, headers: request.headers, body: JSON.parse(text || 'null') })
    // The last answer repeats, so a retried error keeps failing.
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!
    if (answer.hang) return
    if (answer.sse) {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const event of answer.sse) response.write(`event: ${(event as any).type}\ndata: ${JSON.stringify(event)}\n\n`)
      return response.end()
    }
    response.writeHead(answer.status ?? 200, { 'content-type': 'application/json', ...answer.headers })
    response.end(JSON.stringify(answer.body))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    answer: (...next: Answer[]) => void answers.splice(0, answers.length, ...next),
    close: () => new Promise((done) => {
      server.closeAllConnections()
      server.close(done)
    }),
  }
}
