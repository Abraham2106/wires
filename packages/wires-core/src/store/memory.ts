import type {
  DocumentEstado,
  DocumentRecord,
  DocumentStorePort,
} from "../ports.js";

export class InMemoryDocumentStore implements DocumentStorePort {
  private readonly documents = new Map<string, DocumentRecord>();

  async saveDocument(document: DocumentRecord): Promise<void> {
    this.documents.set(document.id, document);
  }

  async findByClave(tenantId: string, clave: string): Promise<DocumentRecord | null> {
    for (const document of this.documents.values()) {
      if (document.tenantId === tenantId && document.clave === clave) {
        return document;
      }
    }
    return null;
  }

  async getDocument(documentId: string): Promise<DocumentRecord | null> {
    return this.documents.get(documentId) ?? null;
  }

  async listPending(tenantId: string): Promise<DocumentRecord[]> {
    return [...this.documents.values()]
      .filter(
        (document) =>
          document.tenantId === tenantId &&
          (document.estado === "EN_REVISION" || document.estado === "EXCEPCION"),
      )
      .sort((a, b) => (a.deadlineAt ?? "").localeCompare(b.deadlineAt ?? ""));
  }

  async updateEstado(documentId: string, estado: DocumentEstado): Promise<void> {
    const current = this.documents.get(documentId);
    if (current === undefined) {
      throw new Error(`ERR_DOCUMENT_NOT_FOUND: ${documentId}`);
    }
    this.documents.set(documentId, { ...current, estado });
  }
}
