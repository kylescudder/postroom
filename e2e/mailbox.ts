import type { Mailbox } from '../src/server/mailbox'
export function fixtureMailbox(): Mailbox {
  return {
    async open() {},
    async discover() {
      return [
        {
          uid: '1001',
          uidValidity: '42',
          from: 'receipts@example.test',
          headers: { 'x-event-type': ['receipt.ready'] },
          subject: 'Your November studio receipt',
          date: '2026-11-30T12:00:00Z'
        },
        {
          uid: '1002',
          uidValidity: '42',
          from: 'receipts@example.test',
          headers: { 'x-event-type': ['receipt.ready'] },
          subject: 'Your December studio receipt',
          date: '2026-12-01T08:00:00Z'
        },
        {
          uid: '1003',
          uidValidity: '42',
          from: 'receipts@example.test',
          headers: { 'x-event-type': ['security.alert'] },
          subject: 'Security alert: new account sign-in',
          date: '2026-12-01T09:00:00Z'
        },
        {
          uid: '1004',
          uidValidity: '42',
          from: 'events@new-service.example.test',
          subject: 'Dispatch completed',
          date: '2026-12-01T09:30:00Z',
          headers: { 'x-routing-class': ['routine.delivery'] }
        }
      ]
    },
    async exists() {
      return true
    },
    async move() {
      throw new Error('Fixture mailbox never permits live moves')
    },
    async close() {}
  }
}
