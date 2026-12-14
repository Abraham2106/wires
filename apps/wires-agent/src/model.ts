/**
 * Puerto del modelo: el bucle del agente no sabe qué modelo hay detrás.
 * El mock determinista sirve para pruebas y demo sin red ni costo.
 */
export interface ModelRequest {
  readonly system: string;
  readonly user: string;
  readonly allowedFields: readonly string[];
}

export interface ModelResponse {
  readonly text: string;
  readonly model: string;
}

export interface ModelPort {
  generate(request: ModelRequest): Promise<ModelResponse>;
}

export class DeterministicMockModel implements ModelPort {
  readonly seen: ModelRequest[] = [];

  async generate(request: ModelRequest): Promise<ModelResponse> {
    this.seen.push(request);
    return {
      text: `Explicación determinista: recibí ${request.allowedFields.length} campos permitidos y propongo la acción que fijan las reglas.`,
      model: "mock-deterministic",
    };
  }
}
