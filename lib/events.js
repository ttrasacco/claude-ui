import { EventEmitter } from 'node:events';

/**
 * Bus des événements temps réel envoyés à l'UI (via SSE, voir routes/events.js).
 * Chaque événement a un `type` : ceux des agents (user, text, status…) et ceux de la voix (`voice`).
 */
export class EventBus {
  #emitter = new EventEmitter().setMaxListeners(0);

  publish(evt) {
    this.#emitter.emit('event', evt);
  }

  /** @returns {() => void} désabonnement */
  subscribe(fn) {
    this.#emitter.on('event', fn);
    return () => this.#emitter.off('event', fn);
  }
}
