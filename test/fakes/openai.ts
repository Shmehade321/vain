import http from 'node:http'
import type { Fake, Script } from './anthropic.ts'

/** A stand-in for the OpenAI Responses API, for the real Codex program. */
export function openai(script: Script): Promise<Fake> {
  let n = 0
  const fake: Fake = { url: '', reqs: [], script, close: () => { s.closeAllConnections(); s.close() } }
  const s = http.createServer((q, r) => {
    let b = ''
    q.on('data', (d) => (b += d)).on('end', async () => {
      if (!q.url!.endsWith('/responses')) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end('{"models":[]}') }
      const body = JSON.parse(b)
      fake.reqs.push(body)
      const a = await fake.script(body, n++), id = 'resp_' + n
      if (a.wait) await new Promise((k) => setTimeout(k, a.wait))
      if (a.drop) return q.socket.destroy()
      if (a.status) { r.writeHead(a.status, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ error: { message: a.text ?? 'Refused', type: a.error ?? 'error', code: a.error } })) }
      r.writeHead(200, { 'content-type': 'text/event-stream' })
      const e = (t: string, d: object) => r.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`)
      e('response.created', { response: { id } })
      const out: any[] = []
      if (a.text) out.push({ type: 'message', role: 'assistant', id: 'm' + n, content: [{ type: 'output_text', text: a.text }] })
      for (const t of a.tools ?? []) out.push(typeof t.input === 'string' ? { type: 'custom_tool_call', id: 'fc' + n, call_id: 'call_' + Math.random().toString(36).slice(2), name: t.name, input: t.input } : { type: 'function_call', id: 'fc' + n, call_id: 'call_' + Math.random().toString(36).slice(2), name: t.name, ...(t.namespace ? { namespace: t.namespace } : {}), arguments: JSON.stringify(t.input) })
      out.forEach((item, output_index) => { e('response.output_item.added', { output_index, item }); e('response.output_item.done', { output_index, item }) })
      const input_tokens = Math.ceil(b.length / 4)
      e('response.completed', { response: { id, usage: { input_tokens, input_tokens_details: { cached_tokens: 0 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: input_tokens + 20 } } })
      r.end()
    })
  })
  return new Promise((k) => s.listen(0, '127.0.0.1', () => { fake.url = `http://127.0.0.1:${(s.address() as { port: number }).port}/v1`; k(fake) }))
}
