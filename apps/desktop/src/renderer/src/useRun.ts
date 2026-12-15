import { useEffect, useReducer, useRef, useState } from "react";
import { applyEvent, emptyRun, type RunState } from "@orhoai/core/projection";

/** Live state of one run: full history from disk, then every new event as it happens. */
export function useRun(runId: string): { state: RunState; busy: boolean; loaded: boolean } {
  const ref = useRef<RunState>(emptyRun(runId));
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    ref.current = emptyRun(runId);
    setLoaded(false);
    let alive = true;
    const pending: Parameters<typeof applyEvent>[1][] = [];
    let ready = false;
    let frame = 0;
    const flush = () => {
      frame = 0;
      rerender();
    };
    const off = window.orho.onEvent((e) => {
      if (e.runId !== runId) return;
      if (!ready) return void pending.push(e);
      applyEvent(ref.current, e);
      if (!frame) frame = requestAnimationFrame(flush);
    });
    const offBusy = window.orho.onBusy((id, b) => id === runId && setBusy(b));
    window.orho.runEvents(runId).then((events) => {
      if (!alive) return;
      for (const e of events) applyEvent(ref.current, e);
      for (const e of pending) applyEvent(ref.current, e);
      ready = true;
      setLoaded(true);
      rerender();
    });
    window.orho.isBusy(runId).then((b) => alive && setBusy(b));
    return () => {
      alive = false;
      off();
      offBusy();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [runId]);

  return { state: ref.current, busy, loaded };
}
