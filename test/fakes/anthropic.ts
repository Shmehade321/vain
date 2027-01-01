import http from 'node:http'

/** A stand-in for the Anthropic Messages API, so tests can drive the real Claude Code program without a model. */
export interface Reply { text?: string; tools?: { name: string; input: unknown; namespace?: string }[]; status?: number; error?: string; drop?: boolean; wait?: number }
export type Script = (body: any, n: number) => Reply | Promise<Reply>
export interface Fake { url: string; reqs: any[]; script: Script; close(): void }

export function anthropic(script: Script): Promise<Fake> {
  let n = 0
  const fake: Fake = { url: '', reqs: [], script, close: () => { s.closeAllConnections(); s.close() } }
  const s = http.createServer((q, r) => {
    let b = ''
    q.on('data', (d) => (b += d)).on('end', async () => {
      const json = (o: unknown, code = 200) => { r.writeHead(code, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)) }
      if (!q.url!.includes('/messages')) return json({})
      if (q.url!.includes('count_tokens')) return json({ input_tokens: 10 })
      const body = JSON.parse(b)
      // Requests without tools are Claude Code's own small helpers, such as naming a conversation, or vain's second look.
      const a: Reply = body.tools?.length || b.includes('Another agent says') ? (fake.reqs.push(body), await fake.script(body, n++)) : { text: 'ok' }
      if (a.wait) await new Promise((k) => setTimeout(k, a.wait))
      if (a.drop) return q.socket.destroy()
      if (a.status) return json({ type: 'error', error: { type: a.error ?? 'error', message: a.text ?? 'Refused' } }, a.status)
      const content: any[] = []
      if (a.text) content.push({ type: 'text', text: a.text })
      for (const t of a.tools ?? []) content.push({ type: 'tool_use', id: 'toolu_' + Math.random().toString(36).slice(2, 12), name: t.name, input: t.input })
      const stop = a.tools?.length ? 'tool_use' : 'end_turn', id = 'msg_' + Math.random().toString(36).slice(2)
      const usage = { input_tokens: Math.ceil(b.length / 4), output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
      if (!body.stream) return json({ id, type: 'message', role: 'assistant', model: body.model, content, stop_reason: stop, stop_sequence: null, usage })
      r.writeHead(200, { 'content-type': 'text/event-stream' })
      const e = (t: string, d: object) => r.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`)
      e('message_start', { message: { id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } })
      content.forEach((x, index) => {
        e('content_block_start', { index, content_block: x.type === 'text' ? { type: 'text', text: '' } : { ...x, input: {} } })
        e('content_block_delta', { index, delta: x.type === 'text' ? { type: 'text_delta', text: x.text } : { type: 'input_json_delta', partial_json: JSON.stringify(x.input) } })
        e('content_block_stop', { index })
      })
      e('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } })
      e('message_stop', {})
      r.end()
    })
  })
  return new Promise((k) => s.listen(0, '127.0.0.1', () => { fake.url = `http://127.0.0.1:${(s.address() as { port: number }).port}`; k(fake) }))
}
/** Finds which agent a request belongs to, by a word in its first message. */
export const about = (body: any, word: string) => JSON.stringify(body.messages.slice(0, 2)).includes(word)
export const lastText = (body: any) => JSON.stringify(body.messages.at(-1))
export const sh = (command: string, more: object = {}) => ({ name: 'Bash', input: { command, description: 'x', ...more } })
