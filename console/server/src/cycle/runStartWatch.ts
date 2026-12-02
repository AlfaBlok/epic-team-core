import type { RunStartCheck } from "../t3/remoteHost.js";

/**
 * can a run start? Every few minutes the console tries the start a wake makes, dry (the worker host's
 * startCheck: its T3 through the tunnel and `coding start --dry-run`). Once every start failed for hours on a marker
 * a start had left while the worker host itself was healthy: the health agents watched the servers, never the start step, and
 * nobody heard until he asked. Now `failsToAlarm` failed checks in a row send the owner one alarm on the failed-wakes
 * path (outside the daily cap), once per episode and again every `realarmMs` while it lasts; /api/health `runStart`
 * shows the state.
 */
export interface RunStartHealth {
  state: "off" | "pending" | "ok" | "fail";
  at?: string;
  /** the first failed check of this episode */
  since?: string;
  /** failed checks in a row */
  fails?: number;
  detail?: string;
  would?: string;
  t3?: boolean;
  alarmedAt?: string;
}

export interface RunStartWatch {
  tick(): Promise<RunStartHealth>;
  health(): RunStartHealth;
  start(everyMs: number): void;
  stop(): void;
}

export const RUN_START_FAILS_TO_ALARM = 2;
export const RUN_START_REALARM_MS = 6 * 3600_000;

export function runStartAlert(h: RunStartHealth, link: string): string {
  return `Runs cannot start: the console's start check failed ${h.fails} times in a row (since ${(h.since ?? "").slice(0, 16)}Z). ${h.detail ?? ""}\nThe team is on it: ${link}`;
}

export function createRunStartWatch(o: {
  check: () => Promise<RunStartCheck>;
  alert: (text: string) => Promise<boolean> | boolean | void;
  log?: (m: string) => void;
  link?: string;
  now?: () => number;
  failsToAlarm?: number;
  realarmMs?: number;
}): RunStartWatch {
  const now = o.now ?? Date.now;
  const n = o.failsToAlarm ?? RUN_START_FAILS_TO_ALARM;
  const gap = o.realarmMs ?? RUN_START_REALARM_MS;
  const log = o.log ?? ((m: string) => console.warn(m));
  let h: RunStartHealth = { state: "pending" };
  let lastAlarm = -Infinity;
  let busy: Promise<RunStartHealth> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  async function once(): Promise<RunStartHealth> {
    let r: RunStartCheck;
    try {
      r = await o.check();
    } catch (e) {
      r = { ok: false, detail: `the check itself failed: ${(e as Error).message.slice(0, 200)}` };
    }
    if (r.skipped) return h;
    const at = new Date(now()).toISOString();
    const facts = { detail: r.detail, ...(r.would ? { would: r.would } : {}), ...(r.t3 !== undefined ? { t3: r.t3 } : {}) };
    if (r.ok) {
      if (h.state === "fail") log(`run start check: runs can start again (failed since ${h.since}, ${h.fails} checks)`);
      h = { state: "ok", at, ...facts };
      lastAlarm = -Infinity;
      return h;
    }
    const fails = (h.state === "fail" ? h.fails ?? 0 : 0) + 1;
    h = { state: "fail", at, since: h.state === "fail" ? h.since : at, fails, ...facts, ...(h.alarmedAt ? { alarmedAt: h.alarmedAt } : {}) };
    log(`[ALERT] run start check failed (${fails} in a row): ${r.detail}`);
    if (fails >= n && now() - lastAlarm >= gap) {
      let sent: unknown;
      try {
        sent = await o.alert(runStartAlert(h, o.link ?? ""));
      } catch (e) {
        log(`run start alarm not sent: ${(e as Error).message}`);
      }
      if (sent !== false) {
        lastAlarm = now();
        h = { ...h, alarmedAt: at };
      }
    }
    return h;
  }

  return {
    tick() {
      busy ??= once().finally(() => void (busy = undefined));
      return busy;
    },
    health: () => h,
    start(everyMs) {
      if (timer || !(everyMs > 0)) return;
      timer = setInterval(() => void this.tick(), everyMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
