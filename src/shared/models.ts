/** A Hermes ACP choice id retains the provider, including named custom endpoints. */
export interface ModelChoice {
  id: string;
  name: string;
  provider: string;
}

export interface SessionModels {
  currentModelId: string;
  availableModels: ModelChoice[];
}

function modelChoice(id: string, name: string): ModelChoice {
  const parts = id.split(':');
  const provider = parts.length < 2 ? '' : parts[0] === 'custom' && parts.length > 2
    ? parts.slice(0, 2).join(':') : parts[0]!;
  return { id, name, provider };
}

export function parseSessionModels(response: unknown): SessionModels | null {
  if (!response || typeof response !== 'object') return null;
  const models = (response as { models?: unknown }).models;
  if (!models || typeof models !== 'object') return null;
  const { currentModelId, availableModels } = models as Record<string, unknown>;
  if (typeof currentModelId !== 'string' || !currentModelId.trim()) return null;
  const choices: ModelChoice[] = [];
  for (const entry of Array.isArray(availableModels) ? availableModels : []) {
    if (!entry || typeof entry.modelId !== 'string' || !entry.modelId.trim()) continue;
    const id: string = entry.modelId;
    if (choices.some((choice) => choice.id === id)) continue;
    // Keep the opaque provider-qualified id intact when switching.
    choices.push(modelChoice(id, typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : id));
  }
  if (!choices.some((choice) => choice.id === currentModelId)) {
    choices.unshift(modelChoice(currentModelId, currentModelId));
  }
  return { currentModelId, availableModels: choices };
}
