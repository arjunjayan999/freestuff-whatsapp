import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { BufferJSON, initAuthCreds, proto } from 'baileys'
import { MongoClient } from 'mongodb'

export function codec(hex) {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw Error('SESSION_ENCRYPTION_KEY must be 32 random bytes in hex.')
  const key = Buffer.from(hex, 'hex')
  return {
    id: (type, id) => createHmac('sha256', key).update(JSON.stringify([type, id])).digest('hex'),
    seal(name, value) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(Buffer.from(name))
      const data = cipher.update(JSON.stringify(value, BufferJSON.replacer))
      return Buffer.concat([iv, data, cipher.final(), cipher.getAuthTag()]).toString('base64')
    },
    open(name, encoded) {
      const data = Buffer.from(encoded, 'base64')
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      cipher.setAAD(Buffer.from(name))
      cipher.setAuthTag(data.subarray(-16))
      const plain = Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()])
      return JSON.parse(plain.toString(), BufferJSON.reviver)
    }
  }
}

// Only one socket may advance this account's Signal keys, including during deploys.
export async function openAuth(uri, hex, onFailure) {
  const { id, seal, open } = codec(hex)
  const client = new MongoClient(uri, { maxPoolSize: 5, serverSelectionTimeoutMS: 10000 })
  const records = client.db().collection('auth')
  const owner = randomUUID()
  const lease = { _id: 'lease', owner }
  const expires = () => new Date(Date.now() + 90000)
  let timer, closed = false, tail = Promise.resolve()
  function write(operation) {
    if (closed) return Promise.reject(Error('Session closed'))
    const job = tail.then(() => client.withSession(session => session.withTransaction(async () => {
      const update = await records.updateOne(lease, { $set: { until: expires() } }, { session })
      if (!update.matchedCount) throw Error('Session ownership lost')
      await operation(session)
    }, { writeConcern: { w: 'majority' }, timeoutMS: 20000 })))
    tail = job.catch(() => { if (!closed) onFailure() })
    return job
  }
  async function close() {
    closed = true
    clearInterval(timer)
    await tail
    try { await records.deleteOne(lease) }
    finally { await client.close() }
  }

  try {
    await records.updateOne({ _id: 'lease', until: { $lte: new Date() } },
      { $set: { owner, until: expires() } }, { upsert: true })
    const saved = await records.findOne({ _id: 'creds' })
    const creds = saved ? open('creds', saved.data) : initAuthCreds()
    const keys = {
      async get(type, ids) {
        const lookup = new Map(ids.map(name => [id(type, name), name]))
        const result = Object.create(null)
        for await (const item of records.find({ _id: { $in: [...lookup.keys()] } })) {
          const value = open(item._id, item.data)
          result[lookup.get(item._id)] = type === 'app-state-sync-key'
            ? proto.Message.AppStateSyncKeyData.fromObject(value) : value
        }
        return result
      },
      async set(changes) {
        const ops = []
        for (const [type, entries] of Object.entries(changes)) {
          for (const [name, value] of Object.entries(entries)) {
            const _id = id(type, name)
            ops.push(value == null ? { deleteOne: { filter: { _id } } }
              : { replaceOne: { filter: { _id }, replacement: { _id, data: seal(_id, value) }, upsert: true } })
          }
        }
        if (ops.length) await write(session => records.bulkWrite(ops, { session }))
      }
    }
    timer = setInterval(() => {
      void write(async () => {}).catch(() => {})
    }, 30000)
    return {
      state: { creds, keys }, close,
      saveCreds() {
        const data = seal('creds', creds)
        return write(session => records.updateOne({ _id: 'creds' }, { $set: { data } }, { session, upsert: true }))
      }
    }
  } catch (error) {
    await close().catch(() => {})
    if (error.code === 11000) throw Error('Session busy. Stop the other process or wait 90 seconds.')
    throw error
  }
}
