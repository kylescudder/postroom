// External fixture harness only; never copied into the production image.
import config from '../server/index'
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env.PORT),
  async fetch(request) {
    const headers = new Headers(request.headers)
    headers.set('Authorization', 'Bearer ' + process.env.E2E_SESSION_TOKEN)
    return config.fetch(new Request(request, { headers }))
  }
})
await Bun.write(
  'artifacts/preview.json',
  JSON.stringify({
    port: server.port,
    origin: process.env.APP_ORIGIN,
    fixture: true
  })
)
console.log(`Fixture preview: ${process.env.APP_ORIGIN}`)
await new Promise<void>((resolve) => {
  process.on('SIGINT', resolve)
  process.on('SIGTERM', resolve)
})
server.stop(true)
