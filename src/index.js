import config from '../config.json' with { type: 'json' }
import { buildApp } from './webhook.js'
import { whatsapp } from './whatsapp.js'

const pairing = process.argv.includes('--pair')
const wa = whatsapp({
  target: process.env.WHATSAPP_GROUP?.trim(),
  uri: process.env.MONGODB_URI,
  key: process.env.SESSION_ENCRYPTION_KEY,
  pairing
})
if (pairing) {
  try {
    console.log('Open WhatsApp → Linked devices → Link a device if a QR appears.')
    await wa.ready()
    console.log('Session saved and group verified. You can start Render.')
  } finally {
    await wa.close()
  }
} else {
  const app = buildApp({ secret: process.env.BRIDGE_SECRET, config, send: wa.send })
  app.addHook('onClose', async () => wa.close())
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void app.close())
  await app.listen({ host: process.env.HOST || '0.0.0.0', port: Number(process.env.PORT || 3000) })
  console.log('HTTP ready. WhatsApp connects when an eligible offer arrives.')
}
