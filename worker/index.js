const encode = new TextEncoder()
const decode64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0))
const empty = status => new Response(null, { status })
const epoch = Date.UTC(2025, 0, 1)

async function authentic(headers, bytes, publicKey) {
  const id = headers.get('webhook-id')
  const stamp = headers.get('webhook-timestamp')
  const signature = headers.get('webhook-signature') ?? ''
  if (!id || !/^\d+$/.test(stamp) || Math.abs(Date.now() - epoch - Number(stamp) * 1000) > 300000)
    return false
  const key = await crypto.subtle.importKey('spki', decode64(publicKey), 'Ed25519', false, ['verify'])
  const prefix = encode.encode(id + '.' + stamp + '.')
  const raw = new Uint8Array(prefix.length + bytes.length)
  raw.set(prefix)
  raw.set(bytes, prefix.length)
  for (const part of signature.split(/\s+/)) {
    if (/^v1a,[A-Za-z0-9+/]{86}(==)?$/.test(part) &&
        await crypto.subtle.verify('Ed25519', key, decode64(part.slice(4)), raw)) return true
  }
  return false
}

async function receive(request, env) {
  if (new URL(request.url).pathname !== '/freestuff') return empty(404)
  if (request.method !== 'POST') return empty(405)
  if (!env.FREESTUFF_PUBLIC_KEY) return empty(503)
  const limit = 1024 * 1024
  if (Number(request.headers.get('content-length')) > limit) return empty(413)
  const bytes = new Uint8Array(await request.arrayBuffer())
  if (bytes.length > limit) return empty(413)
  if (!await authentic(request.headers, bytes, env.FREESTUFF_PUBLIC_KEY)) return empty(401)
  let event
  try { event = JSON.parse(new TextDecoder().decode(bytes)) }
  catch { return empty(400) }
  if (!event?.type) return empty(400)
  if (event.type !== 'fsb:event:announcement_created') return empty(204)

  const products = event.data?.resolvedProducts
  if (!Array.isArray(products) || products.some(p => !Number.isInteger(p?.id) || !p.title))
    return empty(400)
  const announcement = event.data.id ?? request.headers.get('webhook-id')
  // Retry each product independently. Omit unused images, videos and metadata.
  const messages = products.map(({ id, title, store, type, flags, until, notice, description, prices, urls }) =>
    ({ body: { announcement, product: { id, title, store, type, flags, until, notice, description, prices, urls } } }))
  // Cloudflare limits each batch by both size and count.
  const batches = []
  let size = 0
  for (const message of messages) {
    const length = encode.encode(JSON.stringify(message.body)).length
    if (length > 127000) return empty(413)
    if (!batches.length || batches.at(-1).length === 100 || size + length > 248000) {
      batches.push([])
      size = 0
    }
    batches.at(-1).push({ ...message, contentType: 'json' })
    size += length
  }
  try {
    for (const batch of batches) await env.OUTBOX.sendBatch(batch)
  } catch {
    console.error('Queue write failed. Requesting redelivery.')
    return empty(503)
  }
  return empty(204)
}

async function deliver(message, env) {
  try {
    const url = new URL('/deliver', env.RENDER_URL)
    if (url.protocol !== 'https:' || !env.BRIDGE_SECRET) throw Error()
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90000),
      headers: { authorization: 'Bearer ' + env.BRIDGE_SECRET, 'content-type': 'application/json' },
      body: JSON.stringify(message.body)
    })
    // A hosting provider's 200 HTML startup page is not a delivery receipt.
    if (response.status === 204 && response.headers.get('x-bridge-result') === 'complete') {
      message.ack()
      return
    }
    console.warn('Backend unavailable or rejected delivery', response.status)
  } catch {
    console.warn('Backend request failed')
  }
  const delaySeconds = Math.min(900, 90 * 2 ** Math.min(message.attempts - 1, 4))
  message.retry({ delaySeconds })
}

export default {
  fetch: receive,
  async queue(batch, env) {
    for (const message of batch.messages) await deliver(message, env)
  }
}
