import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { OrhoEvent, RunId } from "@orhoai/shared";

/** An event as stored: numbered within its run. */
export interface StoredEvent {
  runId: RunId;
  /** 1-based, gap-free sequence number within the run. */
  seq: number;
  event: OrhoEvent;
}

export type EventListener = (e: StoredEvent) => void;

/**
 * Append-only event log: the single source of truth. The UI and the orchestrator
 * rebuild state from it (see projectRun), so a run can be replayed and resumed after a crash.
 */
export interface EventStore {
  append(runId: RunId, event: OrhoEvent): StoredEvent;
  read(runId: RunId, afterSeq?: number): StoredEvent[];
  runs(): RunId[];
  subscribe(listener: EventListener): () => void;
}

/**
 * One JSONL file per run under `<dir>/<runId>.jsonl`.
 * Each append is one synchronous line write, so a crash loses at most the line being
 * written; a torn last line is skipped on read.
 */
export class FileEventStore implements EventStore {
  private seqs = new Map<RunId, number>();
  private listeners = new Set<EventListener>();

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  private file(runId: RunId) {
    if (!/^[\w-]+$/.test(runId)) throw new Error(`Invalid run id: ${runId}`);
    return join(this.dir, `${runId}.jsonl`);
  }

  append(runId: RunId, event: OrhoEvent): StoredEvent {
    const seq = (this.seqs.get(runId) ?? this.lastSeq(runId)) + 1;
    const stored: StoredEvent = { runId, seq, event };
    appendFileSync(this.file(runId), JSON.stringify(stored) + "\n");
    this.seqs.set(runId, seq);
    for (const l of this.listeners) l(stored);
    return stored;
  }

  read(runId: RunId, afterSeq = 0): StoredEvent[] {
    const f = this.file(runId);
    if (!existsSync(f)) return [];
    const out: StoredEvent[] = [];
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as StoredEvent;
        if (e.seq > afterSeq) out.push(e);
      } catch {
        // torn line from a crash mid-write: ignore
      }
    }
    return out;
  }

  runs(): RunId[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => f.slice(0, -".jsonl".length));
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private lastSeq(runId: RunId): number {
    const events = this.read(runId);
    return events.length ? events[events.length - 1]!.seq : 0;
  }
}
