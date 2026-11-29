import type { PluginFileRecord } from "@vellym/plugin-api";

/** The last acknowledged document per path, independent of render/notification timing. */
export class TokenFileState {
  private current = new Map<string, PluginFileRecord>();
  private replaced = new Map<string, Set<string | undefined>>();

  observe(files: readonly PluginFileRecord[]) {
    for (const file of files) {
      const own = this.current.get(file.relativePath);
      if (!own) this.current.set(file.relativePath, file);
      // An unknown hash is an external edit. The store handles invalidation/reload;
      // never silently adopt it as the base of our next queued write.
    }
  }
  get(path: string) { return this.current.get(path); }
  files() { return [...this.current.values()]; }
  acknowledge(path: string, value: unknown, hash: string) {
    if (!hash) throw new Error("Missing saved token file hash");
    const old = this.current.get(path);
    const replaced = this.replaced.get(path) ?? new Set<string | undefined>();
    replaced.add(old?.hash);
    this.replaced.set(path, replaced);
    this.current.set(path, { ...old, relativePath: path, value, hash } as PluginFileRecord);
  }
  notification(path: string, hash: string | undefined): "current" | "stale" | "external" {
    if (this.current.get(path)?.hash === hash && this.current.has(path)) return "current";
    return this.replaced.get(path)?.has(hash) ? "stale" : "external";
  }
}
