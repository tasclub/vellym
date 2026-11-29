import type { PluginRenderContext } from "@vellym/plugin-api";

type Guard = Parameters<NonNullable<PluginRenderContext["registerPendingChanges"]>>[0];

/** One displayed plugin/view/target owns one registry; renderer-data refreshes do not replace it. */
export class PendingChanges {
  private entries = new Map<Guard, () => void>();
  private listeners = new Set<() => void>();
  private active = true;
  private dirty = false;
  get isActive() { return this.active; }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getSnapshot = () => this.dirty;
  hasChanges = () => this.active && [...this.entries.keys()].some(guard => guard.hasChanges());
  private notify = () => {
    if (!this.active) return;
    this.dirty = this.hasChanges();
    this.listeners.forEach(listener => listener());
  };
  register = (guard: Guard) => {
    if (!this.active) return () => {};
    this.entries.get(guard)?.();
    let registered = true;
    const unsubscribe = guard.subscribe(() => { if (registered) this.notify(); });
    const unregister = () => {
      if (!registered) return;
      registered = false;
      unsubscribe();
      this.entries.delete(guard);
      this.notify();
    };
    this.entries.set(guard, unregister);
    this.notify();
    return unregister;
  };
  async save() {
    try {
      for (const guard of this.entries.keys()) {
        if (!this.active || (guard.hasChanges() && !await guard.save())) return false;
      }
      return this.active && !this.hasChanges();
    } catch { return false; }
  }
  discard() {
    for (const guard of this.entries.keys()) guard.discard();
    this.notify();
  }
  dispose() {
    this.active = false;
    for (const unsubscribe of this.entries.values()) unsubscribe();
    this.entries.clear();
    this.listeners.clear();
  }
}
