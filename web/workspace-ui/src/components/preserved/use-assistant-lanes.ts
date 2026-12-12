import { useLayoutEffect, useRef, useState } from 'react';
import { visibleAssistantLanes, type AssistantLane } from './assistant-lanes';

export const assistantExitMs = 180;

export function useAssistantLanes(lanes: readonly AssistantLane[], childrenOpen: boolean, motion: boolean) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [exited, setExited] = useState<ReadonlySet<string>>(() => new Set());
  const painted = useRef(new Set<string>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const exiting = new Set(motion ? lanes.filter(lane => lane.state === 'failed' &&
    painted.current.has(lane.id) && !exited.has(lane.id)).map(lane => lane.id) : []);
  const { rows, total } = visibleAssistantLanes(lanes, collapsed, exiting, childrenOpen);

  useLayoutEffect(() => {
    const visible = new Set(rows.map(lane => lane.id));
    painted.current = visible;
    for (const id of exiting) {
      if (timers.current.has(id)) continue;
      timers.current.set(id, setTimeout(() => {
        timers.current.delete(id);
        setExited(previous => new Set([...previous, id]));
      }, assistantExitMs));
    }
  });
  useLayoutEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const toggle = (id: string) => setCollapsed(previous => {
    const next = new Set(previous);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return { rows, total, collapsed, toggle };
}
