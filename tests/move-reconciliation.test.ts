import { expect, test } from 'bun:test'
import { message, startImapFixture } from '../scripts/imap-fixture'
import { createMailbox, mailIdentity } from '../src/server/mailbox'
import { ruleInput } from '../src/lib/rules'

test('recovery requires a unique exact destination match and unchanged, absent source UID', async () => {
  const date = 'Mon, 30 Nov 2026 12:00:00 +0000'
  const headers = {
    From: 'billing@example.test',
    Subject: 'Receipt',
    Date: date,
    'Message-ID': '<november@example.test>'
  }
  const destination = 'INBOX/Receipts'
  const credentials = { username: 'fixture', password: 'fixture' }
  const server = await startImapFixture({
    ...credentials,
    folders: ['INBOX', destination],
    messages: [
      message(1, headers),
      message(2, { ...headers, 'Message-ID': '<other@example.test>' })
    ]
  })
  const saved = { ...process.env }
  try {
    process.env.IMAP_ALLOW_PRIVATE_HOSTS = 'true'
    process.env.IMAP_CA_CERT = server.ca
    const config = { ...credentials, host: 'localhost', port: server.port }
    const mailbox = createMailbox(config)
    await mailbox.open([destination], true)
    const [original] = await mailbox.discover([
      {
        ...ruleInput.parse({
          name: 'Monthly',
          kind: 'sender',
          value: headers.From,
          destination,
          enabled: true
        }),
        id: '1',
        revision: 1,
        updatedAt: '2026-12-01'
      }
    ])
    const identity = mailIdentity(original)
    expect(identity).toBeTruthy()
    const proof = {
      uid: '1',
      uidValidity: '42',
      destination,
      date,
      subject: 'Receipt',
      identity: identity!
    }
    const check = () => createMailbox(config)
    expect(await check().findMoved(proof)).toBeUndefined()
    await mailbox.move('2', '42', destination)
    await mailbox.move('1', '42', destination)
    await mailbox.close()
    const start = server.commands.length
    expect(
      await check().findMoved({ ...proof, uidValidity: '99' })
    ).toBeUndefined()
    expect(
      await check().findMoved({ ...proof, subject: 'Other' })
    ).toBeUndefined()
    expect(await check().findMoved(proof)).toEqual({
      destinationUid: '102',
      destinationUidValidity: '42'
    })
    server.addMessage(destination, message(103, headers))
    expect(await check().findMoved(proof)).toBeUndefined()
    expect(
      server.commands
        .slice(start)
        .some((c) => /^(SELECT|UID MOVE|UID STORE|EXPUNGE)|BODY\[/.test(c))
    ).toBe(false)
  } finally {
    await server.stop()
    for (const key of ['IMAP_ALLOW_PRIVATE_HOSTS', 'IMAP_CA_CERT']) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  }
}, 15000)
