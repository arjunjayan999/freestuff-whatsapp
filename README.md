# FreeStuff → Cloudflare Queues → Render → WhatsApp

One number, one group, one message per matching product. A Cloudflare Worker verifies FreeStuff requests and saves products to a queue. A consumer in the same Worker calls Fastify on Render. Baileys links your account. MongoDB Atlas stores encrypted WhatsApp credentials and Signal keys, plus a temporary lock. Announcements stay out of MongoDB.

**Give FreeStuff the Worker URL ending in /freestuff.** Render's /deliver endpoint is for the queue consumer only.

## 1. Prepare your computer and Atlas

Use Node 24 and pnpm 11. Open a terminal in the extracted folder.

```sh
pnpm install --frozen-lockfile
node -e "for (const name of ['SESSION_ENCRYPTION_KEY','BRIDGE_SECRET']) console.log(name+'='+require('node:crypto').randomBytes(32).toString('hex'))"
```

Copy .env.example to .env. Paste the two different generated values there. Keep them private and back them up securely. Never commit .env or show the QR in a screenshot.

- In [Atlas](https://cloud.mongodb.com/) create a free cluster and a dedicated database user with readWrite on the freestuff database. Allow your current public IP under Network Access.
- Copy the Node.js connection string into MONGODB_URI. Include the database name /freestuff before the question mark. URL-encode reserved characters in the username and password.
- Set WHATSAPP_GROUP to the exact unique group name in quotes or a known group ID ending in @g.us. Your account must be a member allowed to post.
- Edit config.json before deploying. The defaults select free-to-keep offers from every store, English descriptions, INR when available and Indian time.

## 2. Pair locally

```sh
pnpm pair
```

On the phone, open WhatsApp → Linked devices → Link a device. Scan the terminal QR. Wait for the group confirmation and let the command exit. This disconnects without logging out. A valid saved session needs no new QR. Only one process should use this database at a time.

Baileys is unofficial. WhatsApp may restrict accounts that use automation. Only post with the group's permission.

## 3. Deploy Render

Push this folder's contents to a private GitHub repository. Keep render.yaml at the repository root. Check that .env and node_modules are excluded. In [Render](https://dashboard.render.com/) choose New → Blueprint and connect the repository. The blueprint defines the free web service, build, start and /health check.

Enter all four values from .env in Render. Paste bare values without surrounding quotes. Add the service's outbound IP ranges from Render's Connect → Outbound panel to Atlas Network Access. Remove your local IP when finished pairing if desired.

Open https://YOUR-SERVICE.onrender.com/health and expect {"status":"up"}. This tests HTTP startup only. The first eligible product opens WhatsApp. Keep one replica. The app reads Render's PORT and binds to 0.0.0.0.

## 4. Deploy Cloudflare

Create your app in the [FreeStuff dashboard](https://dashboard.freestuffbot.xyz/). Copy its Base64 Ed25519 public key. Use your free Workers account with Queues enabled. Run from the project root.

```sh
cd worker
pnpm exec wrangler login
pnpm exec wrangler queues create freestuff-outbox
pnpm exec wrangler deploy
pnpm exec wrangler secret put RENDER_URL
pnpm exec wrangler secret put BRIDGE_SECRET
pnpm exec wrangler secret put FREESTUFF_PUBLIC_KEY
```

Enter each value when prompted. Create the queue only once. The Worker refuses ingestion until its public key is configured.

| Worker setting | Value |
| --- | --- |
| RENDER_URL | https://YOUR-SERVICE.onrender.com with no path |
| BRIDGE_SECRET | Same 64 hex characters as Render |
| FREESTUFF_PUBLIC_KEY | FreeStuff app public key, separate from the REST token |

Keep MONGODB_URI and SESSION_ENCRYPTION_KEY off Cloudflare. Only the backend and your local pairing process need those.

## 5. Connect FreeStuff

Use the workers.dev URL printed by deployment. Append /freestuff, for example https://freestuff-ingress.YOUR-SUBDOMAIN.workers.dev/freestuff. Set compatibility date 2026-11-15 and subscribe to new announcements if prompted. A dashboard ping should return 204 without posting anything. A browser GET returns 405 by design. The next matching announcement tests real delivery.

## Change what gets sent

Edit config.json and redeploy Render. No Worker changes are needed.

| Setting | Meaning |
| --- | --- |
| channels | ["keep"] by default. Other supported channels are timed, mobile, other, assets, prime, gamepass and playstation. Some depend on the FreeStuff plan. |
| stores | [] means all. Use ["steam", "epic", "gog"] to restrict stores. |
| currency | Uppercase currency code. Falls back to USD, EUR or another supplied price. ≈ marks provider conversions. |
| language | Description language such as en. Missing descriptions are omitted. |
| timeZone | IANA time zone such as Asia/Kolkata. |
| template | Include {title}. Optional fields are {store}, {offer}, {price}, {description}, {notice}, {expiry} and {link}. Put optional fields on separate lines. |

## Cold starts and failures

- The Worker verifies raw signed bytes and FreeStuff's custom timestamp before queueing. Ping and update events are acknowledged silently. A failed queue write returns 503 so FreeStuff can retry.
- Each queued product has an independent delivery attempt. The consumer waits up to 90 seconds. A timeout, failure or HTML loading page keeps the product eligible for retry. Delays begin at 90 seconds, double and cap at 15 minutes. The queue allows 100 retries. Free retention is 24 hours. Extended outages can lose messages.
- Fastify acknowledges filtered products immediately. For matches, the pinned Baileys release waits for the WhatsApp server acknowledgement. This does not guarantee that every member has received or read the post.
- Delivery is at least once. The backend coalesces concurrent attempts, remembers successes for 24 hours in memory and reuses a stable message ID. A crash after WhatsApp accepts a message can still produce a duplicate.
- FreeStuff 401 means check the public key. Render 401 means check the shared secret. For 503 check Atlas network access, the group name and linked devices. From worker/ run pnpm exec wrangler tail to inspect retry status. No QR is printed on Render.
- If unlinked, suspend Render, remove the old linked device on your phone and use a fresh dedicated database with matching permissions. Update the local and Render URI, run pnpm pair locally, then resume. If a previous instance was killed, its lock expires after 90 seconds. Keep the same encryption key for an existing session.
- Local tests use generated signatures and a simulated WhatsApp recipient. Run pnpm test in the root. The optional MongoDB integration test needs TEST_MONGO_URI pointing to an empty disposable replica-set database named bridge_test. It writes test records there. From worker/ run pnpm exec wrangler deploy --dry-run to check packaging.

[FreeStuff webhooks](https://docs.freestuffbot.xyz/api-v2/webhooks/) · [Product fields](https://docs.freestuffbot.xyz/api-v2/concepts/) · [Cloudflare limits](https://developers.cloudflare.com/queues/platform/limits/) · [Queue retries](https://developers.cloudflare.com/queues/configuration/batching-retries/) · [Render Free](https://render.com/docs/free) · [Baileys sessions](https://baileys.wiki/authentication/session-management)
