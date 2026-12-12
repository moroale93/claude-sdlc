import type { WsMessage } from "@foundry/shared";

type Listener = (message: WsMessage) => void;

/** Pub/sub in-process tra il gestore dei run e i client WebSocket. */
export class EventBus {
  private readonly listeners = new Set<Listener>();

  publish(message: WsMessage): void {
    for (const listener of this.listeners) {
      try {
        listener(message);
      } catch {
        // Un client rotto non deve fermare gli altri né il run.
      }
    }
  }

  /** Ritorna la funzione per annullare l'iscrizione. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
