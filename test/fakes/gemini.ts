import http from 'node:http'
import type { Fake, Script } from './anthropic.ts'

/** A stand-in for the Gemini API, for the real Antigravity program. */
export function gemini(script: Script): Promise<Fake> {
  let n = 0
  const fake: Fake = { url: '', reqs: [], script, close: () => { s.closeAllConnections(); s.close() } }
  const s = http.createServer((q, r) => {
    let b = ''
    q.on('data', (d) => (b += d)).on('end', async () => {
      const json = (code: number, v: object) => { r.writeHead(code, { 'content-type': 'application/json' }); r.end(JSON.stringify(v)) }
      if (!/generateContent/i.test(q.url!)) return json(200, { models: [] })
      const body = JSON.parse(b), input = Math.ceil(b.length / 4)
      const answer = (parts: object[]) => ({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: input, candidatesTokenCount: 20, totalTokenCount: input + 20 }, modelVersion: 'stand-in' })
      const send = (v: object) => { if (!/stream/i.test(q.url!)) return json(200, v); r.writeHead(200, { 'content-type': 'text/event-stream' }); r.end(`data: ${JSON.stringify(v)}\n\n`) }
      // Without tools it only asks for a title or a summary.
      if (!body.tools) return send(answer([{ text: 'A title' }]))
      body.model = /models\/([^:]+)/.exec(q.url!)?.[1]; body.key = q.headers['x-goog-api-key']
      fake.reqs.push(body)
      const a = await fake.script(body, n++)
      if (a.wait) await new Promise((k) => setTimeout(k, a.wait))
      if (a.drop) return q.socket.destroy()
      if (a.status) return json(a.status, { error: { code: a.status, message: a.text ?? 'Refused', status: a.error ?? 'UNKNOWN' } })
      send(answer([...(a.text ? [{ text: a.text }] : []), ...(a.tools ?? []).map((t) => ({ functionCall: { name: t.name, args: t.input } }))]))
    })
  })
  return new Promise((k) => s.listen(0, '127.0.0.1', () => { fake.url = `http://127.0.0.1:${(s.address() as { port: number }).port}`; k(fake) }))
}
/** How often the agent got the result of a step. */
export const got = (b: any) => (JSON.stringify(b.contents).match(/"functionResponse":/g) ?? []).length
/** A shell command the way the model of Antigravity asks for it. */
export const shell = (CommandLine: string, more: object = {}) => ({ name: 'run_command', input: { CommandLine, toolSummary: 'Run a command', WaitMsBeforeAsync: 20_000, ...more } })
