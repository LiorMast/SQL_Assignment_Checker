/** One EventSource for the whole app: pages subscribe by event type and get a function that unsubscribes. */
import type { GuiEvent } from '../events';

type Listener = (event: GuiEvent) => void;

const listeners = new Map<GuiEvent['type'], Set<Listener>>();
let source: EventSource | undefined;

function connect(): void {
  // The browser reconnects by itself (the server sends `retry: 2000`).
  source = new EventSource('/api/events');
  source.onmessage = (message) => {
    let event: GuiEvent;
    try {
      event = JSON.parse(message.data) as GuiEvent;
    } catch {
      return;
    }
    for (const fn of [...(listeners.get(event.type) ?? [])]) fn(event);
  };
}

/** `onEvent('changed', (e) => ...)`; the connection opens on the first subscription. */
export function onEvent<T extends GuiEvent['type']>(type: T, fn: (event: Extract<GuiEvent, { type: T }>) => void): () => void {
  if (!source) connect();
  const set = listeners.get(type) ?? new Set<Listener>();
  listeners.set(type, set);
  set.add(fn as Listener);
  return () => set.delete(fn as Listener);
}
