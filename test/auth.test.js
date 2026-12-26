import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { MongoClient } from 'mongodb'
import { codec, openAuth } from '../src/auth.js'

const key = randomBytes(32).toString('hex')
test('authenticated encryption preserves binary keys and rejects swaps and corruption', () => {
  const box = codec(key)
  const item = { value: Buffer.from('private') }
  const sealed = box.seal('a', item)
  assert.notEqual(sealed, box.seal('a', item))
  assert.deepEqual(box.open('a', sealed), item)
  assert.throws(() => box.open('b', sealed))
  assert.throws(() => box.open('a', sealed.slice(4)))
})

const uri = process.env.TEST_MONGO_URI
test('replica set persists credentials, fences writers and atomically changes Signal keys', { skip: !uri }, async () => {
  const client = new MongoClient(uri)
  assert.equal(client.db().databaseName, 'bridge_test')
  const collection = client.db().collection('auth')
  assert.equal(await collection.countDocuments(), 0, 'Use an empty bridge_test database')
  let auth
  const failures = []
  const connect = () => openAuth(uri, key, () => failures.push('failed'))
  try {
    auth = await connect()
    await assert.rejects(connect, /busy/)
    auth.state.creds.me = { id: 'test-number@s.whatsapp.net' }
    await auth.saveCreds()
    await auth.state.keys.set({ session: { foo: Buffer.from('private') }, 'app-state-sync-key': { a: { keyData: Buffer.from('key') } } })
    assert.doesNotMatch(JSON.stringify(await collection.find().toArray()), /test-number|private|foo/)
    await auth.close()
    await assert.rejects(openAuth(uri, randomBytes(32).toString('hex'), () => {}))
    auth = await connect()
    assert.equal(auth.state.creds.me.id, 'test-number@s.whatsapp.net')
    assert.equal((await auth.state.keys.get('session', ['foo'])).foo.toString(), 'private')
    assert.equal((await auth.state.keys.get('app-state-sync-key', ['a'])).a.keyData.toString(), 'key')
    await auth.state.keys.set({ session: { foo: null } })
    assert.equal((await auth.state.keys.get('session', ['foo'])).foo, undefined)
    assert.deepEqual(failures, [])
  } finally {
    await auth?.close()
    await client.close()
  }
})
