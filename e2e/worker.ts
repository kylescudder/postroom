import { drainOne } from '../src/server/runner'
import { fixtureMailbox } from './mailbox'
while (true) {
  await drainOne(fixtureMailbox)
  await Bun.sleep(200)
}
