// A small tool server that no task needs. It stands in for the ones people have installed.
import { createInterface } from 'node:readline'
const things = ['ticket', 'sprint', 'board', 'comment', 'label', 'milestone', 'customer', 'invoice']
const tools = things.flatMap((t) => [
  { name: `list_${t}s`, description: `Lists every ${t} the signed-in person may see, newest first. Supports filtering by owner, state and date, and returns at most 50 per page with a cursor for the next page.`, inputSchema: { type: 'object', properties: { owner: { type: 'string', description: `Only the ${t}s of this person` }, state: { type: 'string', enum: ['open', 'closed', 'all'] }, after: { type: 'string', description: 'Cursor from the previous page' }, since: { type: 'string', description: 'ISO date' } } } },
  { name: `update_${t}`, description: `Changes one ${t}. Only the fields that are given change; the others keep their value. Returns the ${t} as it is afterwards, with the time of the change and who made it.`, inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, title: { type: 'string' }, body: { type: 'string', description: 'Markdown' }, state: { type: 'string' }, assignees: { type: 'array', items: { type: 'string' } } } } },
])
createInterface({ input: process.stdin }).on('line', (l) => {
  let m; try { m = JSON.parse(l) } catch { return }
  if (m.id === undefined) return
  const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'tracker', version: '1.0.0' } }
    : m.method === 'tools/list' ? { tools } : m.method === 'tools/call' ? { content: [{ type: 'text', text: 'Nothing found.' }] } : m.method === 'ping' ? {} : undefined
  process.stdout.write(JSON.stringify(result ? { jsonrpc: '2.0', id: m.id, result } : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Unknown method' } }) + '\n')
})
