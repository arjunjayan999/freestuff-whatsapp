import Fastify from 'fastify'
import { createHash, timingSafeEqual } from 'node:crypto'
import { makeFormatter } from './message.js'

const hash = value => createHash('sha256').update(value).digest()

export function buildApp({ secret, config, send }) {
  if (!/^[a-f0-9]{64}$/i.test(secret)) throw Error('BRIDGE_SECRET must be 32 random bytes in hex.')
  const expected = hash('Bearer ' + secret)
  const format = makeFormatter(config)
  const app = Fastify({ logger: false, bodyLimit: 131072 })
  const sent = new Map()

  app.get('/health', async () => ({ status: 'up' }))
  app.post('/deliver', {
    onRequest: async (request, reply) => {
      if (!timingSafeEqual(expected, hash(request.headers.authorization ?? '')))
        return reply.code(401).send()
    }
  }, async ({ body }, reply) => {
    const { announcement, product } = body ?? {}
    if (announcement == null || !Number.isInteger(product?.id) || typeof product.title !== 'string')
      return reply.code(400).send()
    const text = format(product)
    const id = JSON.stringify([announcement, product.id])
    if (text) {
      // Concurrent retries share the send. Failed sends must be eligible again.
      if (!sent.has(id)) {
        const task = Promise.resolve().then(() => send(text, id)).then(() => {
          setTimeout(() => sent.delete(id), 86400000).unref()
        }).catch(error => {
          sent.delete(id)
          throw error
        })
        sent.set(id, task)
      }
      try { await sent.get(id) }
      catch {
        console.warn('Delivery unconfirmed. Cloudflare should retry.', product.id)
        return reply.code(503).send()
      }
    }
    return reply.header('x-bridge-result', 'complete').code(204).send()
  })
  return app
}
