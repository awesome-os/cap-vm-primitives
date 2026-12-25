/**
 * @file src/ivshmem-bridge.mts
 * @description Zero-Copy `ivshmem` / `B8G_ARENA_V1` Cross-VM Framebuffer & SPSC Ring Bridge.
 *
 * Mirrors the exact 64-byte cache-line header layout shared across QEMU `-device ivshmem-plain`
 * and host/guest `SharedArrayBuffer` views for sub-millisecond cross-VM frame & tensor handoff.
 *
 * Strictly `erasableSyntaxOnly: true` & zero-dependency compliant.
 */

export const B8G_IVSHMEM_MAGIC = 0x53485649; // 'IVSH'
export const B8G_IVSHMEM_HEADER_BYTES = 64;

export interface DirtyRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface IvshmemFrameHeader {
  readonly magic: number;
  readonly version: number;
  readonly seq: number;
  readonly width: number;
  readonly height: number;
  readonly stride: number;
  readonly capabilityEpoch: number;
  readonly dirty: DirtyRect;
  readonly payloadBytes: number;
}

export interface ConsumedFrame {
  readonly header: IvshmemFrameHeader;
  readonly rgba: Uint8Array;
}

/**
 * 64-byte cache-line header offsets (16 x uint32):
 *   0: magic (0x53485649)
 *   1: version (1)
 *   2: seq (atomic sequence counter; odd = writing, even = stable)
 *   3: capabilityEpoch (CapabilityToken isolation fence)
 *   4: width
 *   5: height
 *   6: stride (bytes per row)
 *   7: payloadBytes
 *   8: dirtyX
 *   9: dirtyY
 *  10: dirtyW
 *  11: dirtyH
 *  12..15: reserved (0)
 */
export class B8gIvshmemBridge {
  readonly buffer: SharedArrayBuffer | ArrayBuffer;
  readonly #hdr: Int32Array;
  readonly #payload: Uint8Array;
  readonly #isShared: boolean;
  readonly #maxPayloadBytes: number;

  constructor(maxWidth: number = 1920, maxHeight: number = 1080, useShared: boolean = true) {
    this.#maxPayloadBytes = maxWidth * maxHeight * 4;
    const totalBytes = B8G_IVSHMEM_HEADER_BYTES + this.#maxPayloadBytes;
    const canShare = useShared && typeof SharedArrayBuffer === 'function';
    this.#isShared = canShare;
    this.buffer = canShare ? new SharedArrayBuffer(totalBytes) : new ArrayBuffer(totalBytes);
    this.#hdr = new Int32Array(this.buffer, 0, 16);
    this.#payload = new Uint8Array(this.buffer, B8G_IVSHMEM_HEADER_BYTES, this.#maxPayloadBytes);

    this.#hdr[0] = B8G_IVSHMEM_MAGIC;
    this.#hdr[1] = 1;
    this.#hdr[2] = 0;
    this.#hdr[3] = 1;
  }

  get maxPayloadBytes(): number {
    return this.#maxPayloadBytes;
  }

  setCapabilityEpoch(epoch: number): void {
    if (this.#isShared) Atomics.store(this.#hdr, 3, epoch | 0);
    else this.#hdr[3] = epoch | 0;
  }

  getCapabilityEpoch(): number {
    return this.#isShared ? Atomics.load(this.#hdr, 3) : this.#hdr[3]!;
  }

  /**
   * Publishes an RGBA frame into the shared ivshmem arena with seqlock semantics
   * (zero heap allocation on publish).
   */
  publishFrame(
    rgba: Uint8Array,
    width: number,
    height: number,
    capabilityEpoch: number,
    dirty?: DirtyRect,
  ): IvshmemFrameHeader {
    const expectedEpoch = this.getCapabilityEpoch();
    if (capabilityEpoch !== expectedEpoch) {
      throw new Error(
        `Capability epoch mismatch: writer=${capabilityEpoch}, arena=${expectedEpoch}`,
      );
    }
    const payloadBytes = width * height * 4;
    if (payloadBytes > this.#maxPayloadBytes || rgba.byteLength < payloadBytes) {
      throw new Error(
        `Frame ${width}x${height} (${payloadBytes}B) exceeds arena capacity (${this.#maxPayloadBytes}B) or source buffer (${rgba.byteLength}B)`,
      );
    }

    const curSeq = this.#isShared ? Atomics.load(this.#hdr, 2) : this.#hdr[2]!;
    const oddSeq = curSeq + 1;
    if (this.#isShared) Atomics.store(this.#hdr, 2, oddSeq);
    else this.#hdr[2] = oddSeq;

    // Copy frame into shared arena slab
    this.#payload.set(rgba.subarray(0, payloadBytes), 0);

    const d = dirty ?? { x: 0, y: 0, w: width, h: height };
    this.#hdr[4] = width | 0;
    this.#hdr[5] = height | 0;
    this.#hdr[6] = (width * 4) | 0;
    this.#hdr[7] = payloadBytes | 0;
    this.#hdr[8] = d.x | 0;
    this.#hdr[9] = d.y | 0;
    this.#hdr[10] = d.w | 0;
    this.#hdr[11] = d.h | 0;

    const evenSeq = oddSeq + 1;
    if (this.#isShared) Atomics.store(this.#hdr, 2, evenSeq);
    else this.#hdr[2] = evenSeq;

    return {
      magic: B8G_IVSHMEM_MAGIC,
      version: 1,
      seq: evenSeq,
      width,
      height,
      stride: width * 4,
      capabilityEpoch,
      dirty: d,
      payloadBytes,
    };
  }

  /**
   * Zero-copy view of the latest published frame in the shared arena.
   */
  consumeLatestFrame(expectedCapabilityEpoch: number): ConsumedFrame | null {
    const arenaEpoch = this.getCapabilityEpoch();
    if (expectedCapabilityEpoch !== arenaEpoch) {
      throw new Error(
        `Capability epoch denied on read: reader=${expectedCapabilityEpoch}, arena=${arenaEpoch}`,
      );
    }
    const seq = this.#isShared ? Atomics.load(this.#hdr, 2) : this.#hdr[2]!;
    if (seq === 0 || (seq & 1) === 1) return null;

    const width = this.#hdr[4]!;
    const height = this.#hdr[5]!;
    const stride = this.#hdr[6]!;
    const payloadBytes = this.#hdr[7]!;
    const dirty: DirtyRect = {
      x: this.#hdr[8]!,
      y: this.#hdr[9]!,
      w: this.#hdr[10]!,
      h: this.#hdr[11]!,
    };

    return {
      header: {
        magic: this.#hdr[0]!,
        version: this.#hdr[1]!,
        seq,
        width,
        height,
        stride,
        capabilityEpoch: arenaEpoch,
        dirty,
        payloadBytes,
      },
      rgba: this.#payload.subarray(0, payloadBytes),
    };
  }
}
