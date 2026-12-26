import makeWASocket, { DisconnectReason } from 'baileys'
import qrCode from 'qrcode-terminal'
import { createHmac } from 'node:crypto'
import { codec, openAuth } from './auth.js'

const silent = {
  level: 'silent', child() { return this },
  trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}
}

export function selectGroup(groups, target) {
  const byId = target.endsWith('@g.us')
  const matches = Object.values(groups).filter(g =>
    g.id.endsWith('@g.us') && (byId ? g.id : g.subject) === target)
  if (matches.length !== 1) {
    throw Error(matches.length
      ? 'Multiple groups have that name. Use a unique name or set WHATSAPP_GROUP to the group ID.'
      : 'Group not found. Check WHATSAPP_GROUP and your membership.')
  }
  return matches[0].id
}

export function whatsapp({ uri, key, target, pairing = false }) {
  if (!uri || !key || !target) throw Error('Set MONGODB_URI, SESSION_ENCRYPTION_KEY and WHATSAPP_GROUP.')
  codec(key) // Fail early on a malformed encryption key.
  let current, stopping = false

  async function connect() {
    let socket, failed = false
    const auth = await openAuth(uri, key, () => {
      failed = true
      console.error('WhatsApp session write failed.')
      void socket?.destroy()
    })
    async function close() {
      try { await socket?.destroy() }
      finally { await auth.close() }
    }
    try {
      if (!pairing && !auth.state.creds.me?.id) throw Error('Run pnpm pair locally first.')
      socket = makeWASocket({
        auth: auth.state, logger: silent, autoConnect: false, defaultQueryTimeoutMs: 30000,
        markOnlineOnConnect: false, syncFullHistory: false,
        reconnect: ({ statusCode }) => statusCode === DisconnectReason.restartRequired ? 0 : false
      })
      socket.ev.on('creds.update', () => { void auth.saveCreds().catch(() => {}) })
      socket.ev.on('connection.update', ({ qr }) => {
        if (!qr) return
        if (pairing) qrCode.generate(qr, { small: true })
        else void socket.destroy()
      })
      await socket.connect()
      const group = selectGroup(await socket.groupFetchAllParticipating(), target)
      await auth.saveCreds()
      if (failed || socket.status !== 'open') throw Error('WhatsApp session unavailable.')
      return { socket, group, close }
    } catch (error) {
      if (!pairing) console.error('WhatsApp connection failed:', {
  message: error.message,
  code: error.code,
  statusCode: error.output?.statusCode
})
      await close()
      throw error
    }
  }

  // Connect on demand. One in-flight login per process, including after idle time.
  function ready() {
    if (stopping) throw Error('Stopping')
    const previous = current
    current = (async () => {
      if (previous) {
        const session = await previous.catch(() => null)
        if (session?.socket.status === 'open') return session
        await session?.close()
      }
      return connect()
    })()
    return current
  }

  return {
    ready,
    async send(text, id) {
      const { socket, group } = await ready()
      const digest = createHmac('sha256', Buffer.from(key, 'hex')).update('message:' + group + ':' + id)
      const messageId = '3EB0' + digest.digest('hex').slice(0, 18).toUpperCase()
      // Pinned Baileys 7.3.1 forwards awaitServerAck through relayMessage.
      await socket.relayMessage(group, { conversation: text }, { messageId, awaitServerAck: true })
    },
    async close() {
      stopping = true
      const session = await current?.catch(() => null)
      await session?.close() // destroy disconnects without unlinking the phone
    }
  }
}
