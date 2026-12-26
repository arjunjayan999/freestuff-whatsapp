import worker from '../worker/index.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import config from '../config.json' with { type: 'json' }
import { buildApp } from '../src/webhook.js'
import { makeFormatter } from '../src/message.js'
import { selectGroup } from '../src/whatsapp.js'

const keys = generateKeyPairSync('ed25519')
const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
const game = {
  id: 22, title: 'Example 🎮', type: 'keep', store: 'epic',
  prices: [{ currency: 'usd', oldValue: 1200, newValue: 0 },
           { currency: 'inr', oldValue: 49900, newValue: 0 }],
  description: [{ lang: 'en-US', text: 'Explore the islands.' }],
  urls: [{ url: 'https://example.org/a', priority: 1 },
         { url: 'https://example.org/b', priority: 2 }],
  until: Date.UTC(2027, 0, 2, 12)
}
const secret = "ab".repeat(32)
function announcement(...products) {
  return { type: 'fsb:event:announcement_created', data: { resolvedProducts: products } }
}
function request(event, offset = 0) {
  const payload = JSON.stringify(event, null, 2)
  const time = String(Math.floor((Date.now() - Date.UTC(2025, 0, 1)) / 1000) + offset)
  const id = 'msg_123'
  const signature = sign(null, Buffer.from([id, time, payload].join('.')), keys.privateKey)
  return {
    method: 'POST', url: '/freestuff', payload,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'webhook-id': id, 'webhook-timestamp': time,
      'webhook-signature': 'v1a,' + signature.toString('base64')
    }
  }
}

test('filters by store and channel and respects exclusive flag', () => {
  const format = makeFormatter({ ...config, stores: ['steam'] })
  assert.equal(format(game), undefined)
  assert.equal(format({ ...game, store: 'steam', flags: 16 }), undefined)
  assert.equal(format({ ...game, store: 'steam', type: 'other' }), undefined)
})
test('uses available currency without inventing conversion or expiry', () => {
  const format = makeFormatter({ ...config, template: '{title}\n{price}\n{expiry}' })
  const text = format({ ...game, flags: 4, prices: [game.prices[0]] })
  assert.match(text, /\$12/)
  assert.doesNotMatch(text, /Ends|₹/)
})
test('group names must match exactly and uniquely', () => {
  const a = { subject: 'Gaming', id: '1@g.us' }
  const b = { ...a, id: '2@g.us' }
  assert.equal(selectGroup({ a }, 'Gaming'), a.id)
  assert.throws(() => selectGroup({ a }, 'Game'))
  assert.throws(() => selectGroup({ a, b }, 'Gaming'))
  assert.equal(selectGroup({ a, b }, b.id), b.id)
})

function post(input, sendBatch) {
  const req = new Request('https://bridge.example/freestuff', {
    method: 'POST', headers: input.headers, body: input.payload
  })
  return worker.fetch(req, { FREESTUFF_PUBLIC_KEY: publicKey, OUTBOX: { sendBatch } })
}
const env = { RENDER_URL: 'https://app.example', BRIDGE_SECRET: secret }
async function consume(body, attempts = 1) {
  let result
  await worker.queue({ messages: [{
    body, attempts, ack() { result = 'ack' }, retry(opts) { result = opts.delaySeconds }
  }] }, env)
  return result
}
function backend(t, send) {
  const app = buildApp({ secret, config, send })
  t.after(() => app.close())
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const res = await app.inject({ url: url.pathname, method: 'POST', headers: options.headers, payload: options.body })
    return new Response(null, { status: res.statusCode, headers: res.headers })
  })
  return app
}
const job = { announcement: 17, product: game }

test('signed batch through Worker, queue, Fastify, filters and simulated WhatsApp', async t => {
  const sent = [], queued = []
  backend(t, async text => sent.push(text))
  const input = request(announcement(game, { ...game, id: 23, type: 'timed' },
    { id: 24, title: 'Second', type: 'keep', store: 'steam' }))
  const res = await post(input, async batch => queued.push(...batch))
  assert.equal(res.status, 204)
  assert.equal(queued.length, 3)
  for (const item of [...queued, ...queued]) assert.equal(await consume(item.body), 'ack')
  assert.equal(sent.length, 2)
  assert.match(sent[0], /Example 🎮.*₹499~ → FREE.*Explore the islands.*5:30.*example.org\/b/s)
  assert.equal(sent[1], '🎮 *Second*\nSteam · Free to keep')
})
test('signature binds raw body, delivery timestamp and ID', async () => {
  const event = announcement(game)
  const forged = request(event)
  forged.payload += ' '
  const unsigned = request(event)
  delete unsigned.headers['webhook-signature']
  const changed = request(event)
  changed.headers['webhook-id'] = 'other'
  for (const input of [forged, unsigned, changed, request(event, -360), request(event, 360)])
    assert.equal((await post(input)).status, 401)
})
test('ping and updates skip queue, bad payload rejected, failed queue write requests retry', async () => {
  for (const type of ['fsb:event:ping', 'fsb:event:product_updated'])
    assert.equal((await post(request({ type, data: game }))).status, 204)
  assert.equal((await post(request({ type: announcement().type }))).status, 400)
  assert.equal((await post(request(announcement(game)), async () => { throw Error() })).status, 503)
})
test('cold start, loading page and unmarked success never clear queue', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => { throw Error('timeout') })
  assert.equal(await consume(job), 90)
  mock.mock.mockImplementation(async () => new Response('Starting...'))
  assert.equal(await consume(job, 2), 180)
  mock.mock.mockImplementation(async () => new Response(null, { status: 204 }))
  assert.equal(await consume(job, 12), 900)
})
test('unauthorized requests blocked, failed send retries and successful send deduplicates', async t => {
  let calls = 0
  const app = backend(t, async () => { if (++calls === 1) throw Error('disconnected') })
  assert.equal((await app.inject({ method: 'POST', url: '/deliver', payload: job })).statusCode, 401)
  assert.equal((await app.inject('/health')).statusCode, 200)
  assert.equal(calls, 0)
  assert.equal(await consume(job), 90)
  assert.deepEqual(await Promise.all([consume(job), consume(job)]), ['ack', 'ack'])
  assert.equal(calls, 2)
})
test('large announcements respect Cloudflare batch size limits', async () => {
  const batchLengths = []
  const games = [1, 2, 3].map(id => ({ ...game, id, notice: 'x'.repeat(90000) }))
  const response = await post(request(announcement(...games)), async items => batchLengths.push(items.length))
  assert.equal(response.status, 204)
  assert.deepEqual(batchLengths, [2, 1])
})
test('backend does not confirm a pending WhatsApp send', async t => {
  const pending = Promise.withResolvers()
  const started = Promise.withResolvers()
  backend(t, async () => { started.resolve(); await pending.promise })
  let confirmed = false
  const task = consume(job).then(result => { confirmed = result === 'ack' })
  await started.promise
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(confirmed, false)
  pending.resolve()
  await task
  assert.equal(confirmed, true)
})
