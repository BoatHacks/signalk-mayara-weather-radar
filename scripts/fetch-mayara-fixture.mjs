// Downloads Mayara's HALO24 packet capture for local integration tests.
// The file is Apache-2.0 licensed test data from MarineYachtRadar/mayara-server.
// It is NOT committed (fixtures/mayara/ is git-ignored). Run it by hand:
//   node scripts/fetch-mayara-fixture.mjs
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = 'MarineYachtRadar/mayara-server'
const path = 'testdata/pcap/navico-halo24.pcap.gz'
const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'mayara', 'navico-halo24.pcap.gz')

const res = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, {
  headers: { accept: 'application/vnd.github.raw', 'user-agent': 'mayara-weather-radar-fixture-fetch' }
})
if (!res.ok) {
  console.error(`download failed: HTTP ${res.status}`)
  process.exit(1)
}
const bytes = new Uint8Array(await res.arrayBuffer())
await mkdir(dirname(target), { recursive: true })
await writeFile(target, bytes)
console.log(`saved ${bytes.length} bytes to ${target}`)
