import { describe, expect, it, vi } from "vitest";
import { PendingChanges } from "../packages/ui-react/src/plugin/pending-changes.js";

function fixture() {
  let dirty = false;
  const listeners = new Set<() => void>();
  const guard = {
    hasChanges: () => dirty,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    save: vi.fn(async () => { dirty = false; listeners.forEach(listener => listener()); return true; }),
    discard: vi.fn(() => { dirty = false; })
  };
  return { guard, listeners, change: () => { dirty = true; listeners.forEach(listener => listener()); } };
}
describe("plugin pending changes ownership", () => {
  it("evaluates registration and notifications without re-registering guards", async () => {
    const registry = new PendingChanges(), first = fixture(), second = fixture();
    first.change();
    const unsubscribe = registry.register(first.guard);
    registry.register(second.guard);
    expect(registry.getSnapshot()).toBe(true);
    second.change();
    unsubscribe();
    expect(first.listeners.size).toBe(0);
    expect(registry.getSnapshot()).toBe(true);
    expect(await registry.save()).toBe(true);
    expect(second.guard.save).toHaveBeenCalledOnce();
    expect(registry.hasChanges()).toBe(false);
  });
  it("does not treat failed saves or exceptions as successful navigation", async () => {
    const registry = new PendingChanges(), { guard, change } = fixture();
    registry.register(guard); change();
    guard.save.mockResolvedValueOnce(false);
    expect(await registry.save()).toBe(false);
    expect(registry.getSnapshot()).toBe(true);
    guard.save.mockRejectedValueOnce(new Error("offline"));
    expect(await registry.save()).toBe(false);
    registry.discard();
    expect(guard.discard).toHaveBeenCalledOnce();
    expect(registry.hasChanges()).toBe(false);
  });
  it("invalidates old callbacks and registrations after the view/target lifetime", () => {
    const old = new PendingChanges(), next = new PendingChanges(), { guard, change, listeners } = fixture();
    const listener = vi.fn();
    old.subscribe(listener);
    const unregister = old.register(guard);
    const stale = [...listeners][0]!;
    old.dispose();
    change(); stale(); unregister(); old.register(guard);
    expect(listeners.size).toBe(0);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(old.hasChanges()).toBe(false);
    expect(next.getSnapshot()).toBe(false);
  });
  it("unregisters only the conflicting view's guard", () => {
    const registry = new PendingChanges(), first = fixture(), second = fixture();
    const unregister = registry.register(first.guard);
    registry.register(second.guard);
    first.change(); second.change(); unregister();
    expect(registry.hasChanges()).toBe(true);
    registry.discard();
    expect(first.guard.discard).not.toHaveBeenCalled();
    expect(second.guard.discard).toHaveBeenCalledOnce();
  });
});
