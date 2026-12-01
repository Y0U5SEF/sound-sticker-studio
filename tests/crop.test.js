import assert from 'node:assert/strict'
import { test } from 'node:test'
import { centeredSquare, clampSquare } from '../extension/editor/crop.js'

test('centeredSquare takes the largest centered square', () => {
  assert.deepEqual(centeredSquare(1920, 1080), { x: 420, y: 0, size: 1080 })
  assert.deepEqual(centeredSquare(720, 1280), { x: 0, y: 280, size: 720 })
})

test('clampSquare keeps the square inside the source, with even numbers', () => {
  assert.deepEqual(clampSquare({ x: 1500, y: -40, size: 1081 }, 1920, 1080), { x: 840, y: 0, size: 1080 })
  assert.deepEqual(clampSquare({ x: 10.7, y: 3.2, size: 5 }, 640, 480), { x: 10, y: 2, size: 32 })
  assert.deepEqual(clampSquare({ x: 0, y: 0, size: 9999 }, 640, 480), { x: 0, y: 0, size: 480 })
})
