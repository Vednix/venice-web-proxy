/**
 * Blank picture detection: Venice answers a refused generation with HTTP 200
 * and a black picture.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { isBlankImage } from '../src/lib/blank-image.mjs'

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc = (buffer) => {
  let c = 0xffffffff
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type, body) => {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(type, 4, 'latin1')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc(Buffer.concat([Buffer.from(type, 'latin1'), body])), 0)
  return Buffer.concat([head, body, tail])
}

/** A PNG whose pixel (x, y) is `pixel(x, y)` ([r, g, b] or [r, g, b, a]), rows written with `filter`. */
function png(width, height, pixel, { channels = 3, filter = 0 } = {}) {
  const stride = width * channels
  const raw = Buffer.alloc((stride + 1) * height)
  let previous = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(stride)
    for (let x = 0; x < width; x++) pixel(x, y).forEach((value, c) => (row[x * channels + c] = value))
    raw[y * (stride + 1)] = filter
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? row[i - channels] : 0
      const up = previous[i]
      raw[y * (stride + 1) + 1 + i] = (row[i] - (filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : 0)) & 0xff
    }
    previous = row
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = channels === 4 ? 6 : 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

test('an all-black PNG is blank, whatever the row filter', () => {
  for (const filter of [0, 1, 2, 3]) assert.equal(isBlankImage(png(64, 32, () => [0, 0, 0], { filter })), true, `filter ${filter}`)
  assert.equal(isBlankImage(png(64, 32, () => [3, 5, 2])), true, 'near black')
  assert.equal(isBlankImage(png(16, 16, () => [0, 0, 0, 255], { channels: 4 })), true, 'opaque black RGBA')
  assert.equal(isBlankImage(png(16, 16, () => [200, 10, 10, 0], { channels: 4 })), true, 'fully transparent')
})

test('a picture with anything in it is not blank', () => {
  assert.equal(isBlankImage(png(64, 32, (x, y) => (x === 40 && y === 30 ? [255, 255, 255] : [0, 0, 0]))), false, 'one white pixel')
  for (const filter of [1, 2, 3]) assert.equal(isBlankImage(png(64, 32, (x, y) => [x * 4, y * 8, 100], { filter })), false, `gradient, filter ${filter}`)
  assert.equal(isBlankImage(png(16, 16, () => [255, 255, 255])), false, 'white')
  assert.equal(isBlankImage(png(16, 16, () => [20, 20, 20, 255], { channels: 4 })), false, 'dark grey')
})

test('what it cannot read is unknown, never blank', () => {
  assert.equal(isBlankImage(Buffer.from('RIFF....WEBPVP8 ')), null)
  assert.equal(isBlankImage(Buffer.alloc(0)), null)
  assert.equal(isBlankImage(undefined), null)
  const broken = png(16, 16, () => [0, 0, 0])
  assert.equal(isBlankImage(broken.subarray(0, 40)), null)
})
