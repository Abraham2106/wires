/**
 * Serializa operaciones por clave dentro del proceso (por ejemplo, por
 * documento o por tenant+clave). No reemplaza una transacción de base de
 * datos: es la primera barrera, la restricción única de Postgres es la final.
 */
export class KeyedLock {
  private readonly chains = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.chains.set(key, previous.then(() => current));
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.chains.get(key) === current) {
        this.chains.delete(key);
      }
    }
  }
}
