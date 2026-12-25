import assert from 'node:assert/strict';
import test from 'node:test';
import {
  B8G_IVSHMEM_HEADER_BYTES,
  B8G_IVSHMEM_MAGIC,
  B8gIvshmemBridge,
} from '../src/ivshmem-bridge.mts';

test('ivshmem-bridge: publishes and consumes 1080p RGBA frame zero-copy over SharedArrayBuffer', () => {
  const bridge = new B8gIvshmemBridge(1920, 1080, true);
  assert.equal(B8G_IVSHMEM_HEADER_BYTES, 64);
  assert.equal(bridge.consumeLatestFrame(1), null);

  const frame = new Uint8Array(1920 * 1080 * 4);
  frame[0] = 0xde;
  frame[1] = 0xad;
  frame[2] = 0xbe;
  frame[3] = 0xef;

  const t0 = performance.now();
  const hdr = bridge.publishFrame(frame, 1920, 1080, 1, { x: 10, y: 20, w: 640, h: 360 });
  const consumed = bridge.consumeLatestFrame(1);
  const elapsedMs = performance.now() - t0;

  assert.ok(consumed);
  assert.equal(hdr.magic, B8G_IVSHMEM_MAGIC);
  assert.equal(consumed.header.seq, 2);
  assert.equal(consumed.header.width, 1920);
  assert.equal(consumed.header.height, 1080);
  assert.equal(consumed.header.dirty.w, 640);
  assert.equal(consumed.rgba[0], 0xde);
  assert.equal(consumed.rgba[3], 0xef);
  assert.ok(elapsedMs < 50, `Expected fast 1080p handoff, got ${elapsedMs.toFixed(2)}ms`);
});

test('ivshmem-bridge: enforces CapabilityToken epoch fence on both write and read', () => {
  const bridge = new B8gIvshmemBridge(64, 64, true);
  bridge.setCapabilityEpoch(42);
  const frame = new Uint8Array(64 * 64 * 4);

  assert.throws(() => bridge.publishFrame(frame, 64, 64, 1), /Capability epoch mismatch/);
  bridge.publishFrame(frame, 64, 64, 42);
  assert.throws(() => bridge.consumeLatestFrame(99), /Capability epoch denied/);
  assert.ok(bridge.consumeLatestFrame(42));
});
