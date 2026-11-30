/**
 * Reading the delta chains of many stored objects at once, for a fetch
 * that has to send them whole (`pack-stream.ts`).
 *
 * A shallow fetch sends the newest version of every file, and thousands of
 * them are stored as deltas against versions it does not send. Rebuilt one
 * after another, each chain is followed a read of the bucket at a time,
 * and the chains of a repository's files cross the whole pack: the CI
 * fetch of #1447 rebuilt 4 928 objects (4 MiB of them) from 16 917 entries
 * spread over 73 MiB of a 94 MiB pack, and made 2 159 reads of 594 MB.
 *
 * So the chains are read together: an `ofs-delta`'s base always lies
 * before it in its pack, so a pack read from its end down meets every
 * entry of a chain before the entry it rests on, and each region holding
 * entries that are needed is read once. Neighbours closer than
 * `SWEEP_GAP_BYTES` share a request, several requests are in flight, and
 * only the entries of the chains are kept, as they are stored (header and
 * zlib stream), for `PackStore.readAt` to rebuild from. A `ref-delta`'s
 * base can be anywhere: in the read it came with (a pushed delta keeps its
 * `ref-delta` header through a repack), elsewhere in its pack, or in
 * another pack, whose sweep runs beside this one.
 *
 * What does not fit (`SWEEP_HOLD_BYTES` in all, an entry over
 * `SWEEP_READ_BYTES`) is left out, and `readAt` reads it through the
 * block cache as before: slower, never wrong.
 */
import { GitError, decodeEntryHeader, isDeltaType } from "@infrawrench/git-core";
import type { HeldEntries, PackHandle, PackStore } from "./pack-store";

/** Needed entries this close together are read in one request, and the bytes between them dropped. */
export const SWEEP_GAP_BYTES = 256 * 1024;
/** One request covers at most this much of a pack, and an entry larger than this is not held. */
export const SWEEP_READ_BYTES = 4 * 1024 * 1024;
/** Requests in flight or waiting to be looked at, and the bytes they may hold. */
export const SWEEP_READS_AT_ONCE = 8;
export const SWEEP_READ_AHEAD_BYTES = 12 * 1024 * 1024;
/** A pack's first entry starts after its header. */
const PACK_HEADER_BYTES = 12;
/** Entries held for the rebuilds, at most. */
export const SWEEP_HOLD_BYTES = 32 * 1024 * 1024;

/** Largest number first, with stale entries skipped by the caller. */
class MaxHeap {
  private readonly items: number[] = [];

  get size(): number {
    return this.items.length;
  }

  peek(): number | undefined {
    return this.items[0];
  }

  push(value: number): void {
    const items = this.items;
    let at = items.push(value) - 1;
    while (at > 0) {
      const parent = (at - 1) >>> 1;
      if (items[parent]! >= value) break;
      items[at] = items[parent]!;
      at = parent;
    }
    items[at] = value;
  }

  pop(): number | undefined {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (items.length > 0 && last !== undefined) {
      let at = 0;
      for (;;) {
        const left = at * 2 + 1;
        if (left >= items.length) break;
        const right = left + 1;
        const child = right < items.length && items[right]! > items[left]! ? right : left;
        if (items[child]! <= last) break;
        items[at] = items[child]!;
        at = child;
      }
      items[at] = last;
    }
    return top;
  }
}

/** What one pack still owes the sweep: entries wanted and not held, highest first. */
interface PackWants {
  readonly offsets: Set<number>;
  readonly order: MaxHeap;
}

interface Read {
  readonly start: number;
  readonly end: number;
  readonly bytes: Promise<Uint8Array>;
}

export class ChainSweep {
  private readonly held = new Map<PackHandle, Map<number, Uint8Array>>();
  private readonly wants = new Map<PackHandle, PackWants>();
  private heldBytes = 0;
  /** The budget ran out: nothing more is held, and `readAt` reads the rest itself. */
  private full = false;
  /** Sweeps under way, a pack each. */
  private readonly running = new Map<PackHandle, Promise<void>>();
  private started = false;
  private failure: unknown = null;

  constructor(
    private readonly store: PackStore,
    private readonly packs: readonly PackHandle[],
    private readonly maxHold = SWEEP_HOLD_BYTES,
  ) {}

  /** The entries held, for `PackStore.readAt`. */
  readonly entries: HeldEntries = (pack, offset) => this.held.get(pack)?.get(offset);

  /** Bytes of entries held. */
  get holding(): number {
    return this.heldBytes;
  }

  /**
   * An object to be rebuilt, stored at `offset`: its entry when the caller
   * has already read it, so only what it rests on is read.
   */
  add(pack: PackHandle, offset: number, entry: Uint8Array | null): void {
    if (entry === null) this.want(pack, offset);
    else this.hold(pack, offset, entry);
  }

  /**
   * Reads every entry the chains need, each pack from its end down. The
   * packs are swept at once: a pushed pack's deltas rest on the pack before
   * it, and a chain through a dozen pushes would otherwise be a dozen
   * passes one after another. A pack whose sweep has ended starts again
   * when an entry in another asks for something in it.
   */
  async run(): Promise<void> {
    this.started = true;
    for (const pack of this.wants.keys()) this.start(pack);
    while (this.running.size > 0) await Promise.all(this.running.values());
    if (this.failure !== null) throw this.failure;
  }

  private start(pack: PackHandle): void {
    if (!this.started || this.full || this.failure !== null || this.running.has(pack)) return;
    if ((this.wants.get(pack)?.offsets.size ?? 0) === 0) return;
    const sweeping = this.sweep(pack)
      .catch((error: unknown) => {
        this.failure ??= error;
      })
      .finally(() => {
        this.running.delete(pack);
        this.start(pack);
      });
    this.running.set(pack, sweeping);
  }

  /**
   * Keeps a stored entry and asks for what it rests on. Returns where that
   * is when it is newly asked for and in the same pack, so a read that
   * holds it too can take it at once.
   */
  private hold(pack: PackHandle, offset: number, entry: Uint8Array): number | null {
    this.wants.get(pack)?.offsets.delete(offset);
    if (this.full) return null;
    if (this.heldBytes + entry.length > this.maxHold) {
      this.full = true;
      return null;
    }
    let held = this.held.get(pack);
    if (!held) {
      held = new Map();
      this.held.set(pack, held);
    }
    if (held.has(offset)) return null;
    held.set(offset, entry);
    this.heldBytes += entry.length;
    const header = decodeEntryHeader(entry, 0, offset);
    if (!header) throw new GitError("bad-pack", `entry at ${offset} is cut short`);
    if (!isDeltaType(header.type)) return null;
    if (header.type === "ofs-delta") {
      return this.want(pack, header.baseOffset!) ? header.baseOffset! : null;
    }
    // A `ref-delta` a push brought keeps its header through a repack, so its base is
    // often in this same pack, and often in the read this entry came from.
    // Not found, `readAt` says so when it gets there.
    const located = this.store.locate(this.packs, header.baseOid!);
    if (!located || !this.want(located.pack, located.offset)) return null;
    return located.pack === pack ? located.offset : null;
  }

  /**
   * Asks for the entry at `offset`. False when it is held or already asked
   * for. Every chain is followed to its end, even past an object the cache
   * has rebuilt: the cache may have let it go by the time it is needed.
   */
  private want(pack: PackHandle, offset: number): boolean {
    if (this.held.get(pack)?.has(offset)) return false;
    let wants = this.wants.get(pack);
    if (!wants) {
      wants = { offsets: new Set(), order: new MaxHeap() };
      this.wants.set(pack, wants);
    }
    if (wants.offsets.has(offset)) return false;
    wants.offsets.add(offset);
    wants.order.push(offset);
    // Its pack's sweep may have ended, or not begun.
    this.start(pack);
    return true;
  }

  private lengthOf(pack: PackHandle, offset: number): number {
    const length = pack.lengthAt(offset);
    if (length === undefined) throw new GitError("bad-index", `no entry at ${offset} in a pack`);
    return length;
  }

  private async sweep(pack: PackHandle): Promise<void> {
    const wants = this.wants.get(pack)!;
    const queue: Read[] = [];
    let queuedBytes = 0;
    const covered = (offset: number): boolean =>
      queue.some((read) => offset >= read.start && offset < read.end);

    /** The highest entry still wanted that no read in the queue covers, taken off the heap. */
    const nextWanted = (): number | null => {
      for (;;) {
        const top = wants.order.peek();
        if (top === undefined) return null;
        if (!wants.offsets.has(top) || covered(top)) {
          // Held already, or found when the read that covers it is looked at.
          wants.order.pop();
          continue;
        }
        return top;
      }
    };

    const issue = (): void => {
      while (!this.full && queue.length < SWEEP_READS_AT_ONCE) {
        const top = nextWanted();
        if (top === null) return;
        const topLength = this.lengthOf(pack, top);
        if (topLength > SWEEP_READ_BYTES) {
          // Too large to hold: `readAt` reads it, and what it rests on, itself.
          wants.order.pop();
          wants.offsets.delete(top);
          continue;
        }
        const end = top + topLength;
        if (queue.length > 0 && queuedBytes + topLength > SWEEP_READ_AHEAD_BYTES) return;
        wants.order.pop();
        let start = top;
        for (;;) {
          const below = nextWanted();
          if (below === null) break;
          const belowLength = this.lengthOf(pack, below);
          if (start - (below + belowLength) > SWEEP_GAP_BYTES || end - below > SWEEP_READ_BYTES) {
            break;
          }
          wants.order.pop();
          start = below;
        }
        // A little below the lowest entry too: what it rests on is usually just under it, and
        // reading it now saves a round trip for each step down a chain.
        start = Math.max(PACK_HEADER_BYTES, start - SWEEP_GAP_BYTES, end - SWEEP_READ_BYTES);
        const read = { start, end, bytes: pack.fetchRange(start, end - start) };
        // Awaited in order below. Until then a failure must not count as unhandled.
        read.bytes.catch(() => undefined);
        queue.push(read);
        queuedBytes += end - start;
      }
    };

    for (issue(); queue.length > 0; issue()) {
      const read = queue.shift()!;
      queuedBytes -= read.end - read.start;
      const bytes = await read.bytes;
      if (bytes.length !== read.end - read.start) {
        throw new GitError("bad-pack", `pack ${pack.id} is cut short`);
      }
      // What this read holds, highest first: a base found below an entry may be in it too.
      const here = new MaxHeap();
      for (const offset of wants.offsets) {
        if (offset >= read.start && offset < read.end) here.push(offset);
      }
      for (let offset = here.pop(); offset !== undefined; offset = here.pop()) {
        if (!wants.offsets.has(offset)) continue;
        const length = this.lengthOf(pack, offset);
        if (offset + length > read.end) {
          wants.order.push(offset);
          continue;
        }
        const at = offset - read.start;
        const base = this.hold(pack, offset, bytes.slice(at, at + length));
        if (this.full) return;
        // A `ref-delta`'s base can lie above it.
        if (base !== null && base >= read.start && base < read.end) here.push(base);
      }
    }
    // Nothing is left that a read could find: whatever is still asked for, `readAt` reads.
    if (!this.full) wants.offsets.clear();
  }
}
