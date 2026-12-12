// The post log's record of what a post looked like: Telegram's own text and
// entities, and the whole keyboard with a copy payload never written
// (post-log.ts). The settle sweep edits from these fields and nothing else.

import { test, expect } from 'bun:test'
import { outEntry, teeKeyboard } from './post-log.ts'

test('outEntry keeps Telegram text and entities, and [] when Telegram gave none', () => {
  const withEnts = outEntry({
    chat_id: '-100', message_id: 7, text: 'a', edit: false,
    rendered: 'a b', entities: [{ type: 'bold', offset: 0, length: 1 }],
  })
  expect(withEnts.rendered).toBe('a b')
  expect(withEnts.entities).toEqual([{ type: 'bold', offset: 0, length: 1 }])

  const plain = outEntry({ chat_id: '-100', message_id: 8, text: 'b', edit: false, rendered: 'b' })
  expect(plain.entities).toEqual([])
})

test('a line with no Telegram text carries neither rendered nor entities', () => {
  const e = outEntry({ chat_id: '-100', message_id: 9, text: 'c', edit: false, entities: [{ type: 'bold', offset: 0, length: 1 }] })
  expect('rendered' in e).toBe(false)
  expect('entities' in e).toBe(false)
})

test('keyboard logs style, url and callback data, and a copy payload is never written', () => {
  const markup = {
    inline_keyboard: [
      [{ text: 'Yes', callback_data: 'sq|yes', style: 'success' }, { text: 'Doc', url: 'https://example.com/x' }],
      [{ text: 'Run', copy_text: { text: 'secret-command --now' } }],
    ],
  }
  const e = outEntry({ chat_id: '-100', message_id: 10, text: 't', edit: false, reply_markup: markup, rendered: 't' })
  expect(e.keyboard).toEqual([
    [{ text: 'Yes', callback_data: 'sq|yes', style: 'success' }, { text: 'Doc', url: 'https://example.com/x' }],
    [{ text: 'Run', copy: true }],
  ])
  expect(JSON.stringify(e)).not.toContain('secret-command')
  // The old buttons field is unchanged, so no reader moves.
  expect(e.buttons).toEqual([
    { row: 0, text: 'Yes', data: 'sq|yes' },
    { row: 0, text: 'Doc', data: null },
    { row: 1, text: 'Run', data: 'copy' },
  ])
})

test('no markup is an empty keyboard: what Telegram holds after an edit with none', () => {
  expect(teeKeyboard(undefined)).toEqual([])
  expect(teeKeyboard({ inline_keyboard: [] })).toEqual([])
  const e = outEntry({ chat_id: '-100', message_id: 11, text: 'u', edit: true, rendered: 'u' })
  expect(e.keyboard).toEqual([])
  expect('buttons' in e).toBe(false)
})

test('link_preview_options is kept from Telegram\'s answer when it gives one, and absent otherwise', () => {
  const off = { is_disabled: true }
  const e = outEntry({ chat_id: '-100', message_id: 12, text: 'p', edit: false, rendered: 'p', entities: [], link_preview_options: off })
  expect(e.link_preview_options).toEqual(off)
  const none = outEntry({ chat_id: '-100', message_id: 13, text: 'q', edit: false, rendered: 'q' })
  expect('link_preview_options' in none).toBe(false)
  // No Telegram text, no record of the preview either: the line says nothing about it.
  const bare = outEntry({ chat_id: '-100', message_id: 14, text: 'r', edit: false, link_preview_options: off })
  expect('link_preview_options' in bare).toBe(false)
})
