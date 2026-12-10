/**
 * Recording clock. All event times are integer ms since `start()`, never negative.
 * CDP sends two kinds of time: wall time (epoch ms or s) and monotonic seconds
 * (`Network.*` `timestamp`). `calibrate()` links the monotonic clock to wall time.
 */
export class Clock {
  private startWallMs = 0;
  private startPerfMs = 0;
  /** Wall ms minus monotonic ms, set by `calibrate()`. */
  private monoOffsetMs: number | undefined;

  start(): void {
    this.startWallMs = Date.now();
    this.startPerfMs = performance.now();
  }

  now(): number {
    return toMs(performance.now() - this.startPerfMs);
  }

  /** Epoch ms (e.g. `Runtime.consoleAPICalled.timestamp`) to recording ms. */
  fromWallMs(wallMs: number): number {
    return toMs(wallMs - this.startWallMs);
  }

  /** Link CDP monotonic seconds to epoch seconds (`requestWillBeSent` has both). */
  calibrate(monotonicS: number, wallS: number): void {
    this.monoOffsetMs = wallS * 1000 - monotonicS * 1000;
  }

  get calibrated(): boolean {
    return this.monoOffsetMs !== undefined;
  }

  /** CDP monotonic seconds to recording ms. Before calibration it falls back to `now()`. */
  fromCdpMonotonic(ts: number): number {
    if (this.monoOffsetMs === undefined) return this.now();
    return this.fromWallMs(ts * 1000 + this.monoOffsetMs);
  }
}

function toMs(ms: number): number {
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0;
}
