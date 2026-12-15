import { DEFAULT_SLOTS } from "../shared/latency.ts";

/**
 * Admission control for model slots. Extra callers wait here instead of
 * all hitting the generator at once. One process, one pool — on Netlify
 * Server that is one instance. A second instance has its own slots.
 */
export class SlotPool {
  private size: number;
  private inUse = 0;
  private waiters: Array<() => void> = [];

  constructor(size: number) {
    this.size = Math.max(1, size);
  }

  get stats(): { size: number; inUse: number; waiting: number } {
    return { size: this.size, inUse: this.inUse, waiting: this.waiters.length };
  }

  setSize(size: number): void {
    this.size = Math.max(1, Math.floor(size));
    this.wake();
  }

  async acquire(): Promise<void> {
    if (this.inUse < this.size) {
      this.inUse += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
  }

  release(): void {
    this.inUse = Math.max(0, this.inUse - 1);
    this.wake();
  }

  private wake(): void {
    while (this.waiters.length > 0 && this.inUse < this.size) {
      this.inUse += 1;
      const next = this.waiters.shift();
      next?.();
    }
  }
}

export const pool = new SlotPool(DEFAULT_SLOTS);
