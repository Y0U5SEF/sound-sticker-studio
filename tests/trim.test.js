import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clampRange } from '../extension/editor/trim.js'

test('clampRange keeps the selection inside the video', () => {
  assert.deepEqual(clampRange(0, 5, 12), { start: 0, length: 5 })
  assert.deepEqual(clampRange(10, 5, 12), { start: 7, length: 5 }, 'moves the start back before shrinking')
  assert.deepEqual(clampRange(0, 5, 3.2), { start: 0, length: 3.2 }, 'never longer than the video')
  assert.deepEqual(clampRange(-1, 0.1, 12), { start: 0, length: 0.5 }, 'minimum length')
  assert.deepEqual(clampRange(0, 60, 120), { start: 0, length: 30 }, 'maximum length')
})

test('clampRange rounds to 10 ms', () => {
  const r = clampRange(1.23456, 2.34567, 10)
  assert.ok(Math.abs(r.start - 1.23) < 1e-9 && Math.abs(r.length - 2.35) < 1e-9)
})
