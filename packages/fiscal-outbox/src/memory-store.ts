import type { OutboxEstado, OutboxItem, OutboxStore } from "./types.js";

export class InMemoryOutboxStore implements OutboxStore {
  private readonly items = new Map<string, OutboxItem>();

  async findByDedupeKey(dedupeKey: string): Promise<OutboxItem | null> {
    for (const item of this.items.values()) {
      if (item.dedupeKey === dedupeKey) return item;
    }
    return null;
  }

  async get(itemId: string): Promise<OutboxItem | null> {
    return this.items.get(itemId) ?? null;
  }

  async save(item: OutboxItem): Promise<void> {
    this.items.set(item.id, item);
  }

  async update(item: OutboxItem): Promise<void> {
    this.items.set(item.id, item);
  }

  async listByEstado(estado: OutboxEstado): Promise<OutboxItem[]> {
    return [...this.items.values()].filter((item) => item.estado === estado);
  }
}
