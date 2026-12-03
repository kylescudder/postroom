// Disposable production-build preview, using the real sign-in flow.
import config from '../server/index'
const server = Bun.serve(config)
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
