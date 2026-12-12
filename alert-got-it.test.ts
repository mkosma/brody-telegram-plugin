// Got it on a P0 post (2026-12-07, FLEET 1670 msgs 7764-7765). The bridge runs
// `fleet-andon --tap ga`, and on a yes edits the tapped post: the Got it button
// goes, the line "Acknowledged <h:mma>" is added, and the other buttons stay.

import { test, expect } from 'bun:test'
import { parseAlertTap, serveAlertTap, markAcknowledged, type AlertTapDeps } from './alert-tap.ts'

const P0_KB = () => ({
  inline_keyboard: [
    [{ text: 'Got it', callback_data: 'al:ga:maxi:abcdef123456', style: 'success' }],
    [
      { text: 'Talk to Grady', callback_data: 'al:tk:maxi:abcdef123456', style: 'primary' },
      { text: 'Downgrade to P2', callback_data: 'al:dg:maxi:abcdef123456', style: 'primary' },
    ],
    [{ text: 'Open doc', callback_data: 'omf:abcdef123456', style: 'primary' }],
  ],
})

test('the ga verb parses as an alert tap and runs fleet-andon --tap ga', () => {
  expect(parseAlertTap('al:ga:maxi:abcdef123456')).toEqual({ kind: 'al', verb: 'ga', host: 'maxi', id: 'abcdef123456' })
  expect(parseAlertTap('al:zz:maxi:abcdef123456')).toBeUndefined()
})

test('Got it removes only its own button and appends the line, keeping the others', async () => {
  const edits: Array<{ text: string; markup: ReturnType<typeof P0_KB> }> = []
  const r = await markAcknowledged(
    { edit: async (text, markup) => { edits.push({ text, markup: markup as never }) }, stderr: () => {} },
    P0_KB(), 'al:ga:maxi:abcdef123456', 'Needs you: the deck is down (maxi)', 'Acknowledged 7:02p',
  )
  expect(r).toBe('acknowledged')
  expect(edits).toHaveLength(1)
  expect(edits[0].text).toBe('Needs you: the deck is down (maxi)\nAcknowledged 7:02p')
  const rows = edits[0].markup.inline_keyboard
  expect(rows.flat().map(b => b.callback_data)).toEqual(['al:tk:maxi:abcdef123456', 'al:dg:maxi:abcdef123456', 'omf:abcdef123456'])
  // The kept buttons are not frozen or marked: text and style are as they were.
  expect(rows[0][0]).toEqual({ text: 'Talk to Grady', callback_data: 'al:tk:maxi:abcdef123456', style: 'primary' })
})

test('Got it sends back the entities the post carries, so bold and links survive the edit', async () => {
  const seen: Array<{ text: string; entities: unknown }> = []
  const entities = [{ type: 'bold', offset: 0, length: 6 }, { type: 'text_link', offset: 7, length: 4, url: 'https://t.me/c/1/2/3' }]
  const r = await markAcknowledged(
    { edit: async (text, _markup, ents) => { seen.push({ text, entities: ents }) }, stderr: () => {} },
    P0_KB(), 'al:ga:maxi:abcdef123456', 'Needs you: the deck is down (maxi)', 'Acknowledged 7:02p', entities,
  )
  expect(r).toBe('acknowledged')
  expect(seen).toEqual([{ text: 'Needs you: the deck is down (maxi)\nAcknowledged 7:02p', entities }])
  // No entities on the post: the edit sends none, as before.
  const plain: unknown[] = []
  await markAcknowledged(
    { edit: async (_t, _m, ents) => { plain.push(ents) }, stderr: () => {} },
    P0_KB(), 'al:ga:maxi:abcdef123456', 'x', 'Acknowledged 7:02p', [],
  )
  expect(plain).toEqual([undefined])
})

test('a tap on a message with no Got it button, or a line already there, changes nothing', async () => {
  const edits: unknown[] = []
  const deps = { edit: async (t: string) => { edits.push(t) }, stderr: () => {} }
  expect(await markAcknowledged(deps, P0_KB(), 'al:ga:maxi:000000000000', 'x', 'Acknowledged 7:02p')).toBe('unchanged')
  expect(await markAcknowledged(deps, P0_KB(), 'al:ga:maxi:abcdef123456', 'x\nAcknowledged 7:02p', 'Acknowledged 7:02p')).toBe('unchanged')
  expect(await markAcknowledged(deps, undefined, 'al:ga:maxi:abcdef123456', 'x', 'Acknowledged 7:02p')).toBe('unchanged')
  expect(edits).toEqual([])
})

test('a failed edit is reported and never rejects', async () => {
  const errs: string[] = []
  const r = await markAcknowledged(
    { edit: async () => { throw new Error('message is not modified') }, stderr: s => { errs.push(s) } },
    P0_KB(), 'al:ga:maxi:abcdef123456', 'x', 'Acknowledged 7:02p',
  )
  expect(r).toBe('failed')
  expect(errs.join('')).toContain('message is not modified')
})

test('serveAlertTap passes the acknowledged line through, and posts nothing for a Got it', async () => {
  const sent: unknown[] = []
  const deps: AlertTapDeps = {
    run: async () => ({
      rc: 0, stderr: '',
      stdout: JSON.stringify({ ok: true, key: 'k', button: 'got-it', toast: 'Got it.', acknowledged: 'Acknowledged 7:02p' }) + '\n',
    }),
    send: async (...a) => { sent.push(a); return { message_id: 1 } },
    topics: () => undefined,
    log: () => {},
    stderr: () => {},
  }
  const served = await serveAlertTap(deps, { kind: 'al', verb: 'ga', host: 'maxi', id: 'abcdef123456' }, { chat_id: '-100', message_id: 9, user_id: '1' })
  expect(served.ok).toBe(true)
  expect(served.acknowledged).toBe('Acknowledged 7:02p')
  await served.after
  expect(sent).toEqual([])
})

test('a refused Got it carries no acknowledged line, so nothing is edited', async () => {
  const deps: AlertTapDeps = {
    run: async () => ({ rc: 0, stderr: '', stdout: JSON.stringify({ ok: false, toast: 'Got it is for a P0 alert.' }) + '\n' }),
    send: async () => ({ message_id: 1 }),
    topics: () => undefined,
    log: () => {},
    stderr: () => {},
  }
  const served = await serveAlertTap(deps, { kind: 'al', verb: 'ga', host: 'maxi', id: 'abcdef123456' }, { user_id: '1' })
  expect(served.ok).toBe(false)
  expect(served.acknowledged).toBeUndefined()
})
