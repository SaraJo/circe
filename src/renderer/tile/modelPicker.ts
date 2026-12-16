import type { TileTabsView } from '../../shared/types';
import type { ModelChoice } from '../../shared/models';

function modelName(choice: ModelChoice): string {
  return choice.name.includes(' · ') ? choice.name.split(' · ').slice(1).join(' · ') : choice.name;
}

function providerName(id: string): string {
  const names: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic', openrouter: 'OpenRouter', ollama: 'Ollama', google: 'Google', 'custom:ollama': 'Ollama' };
  return names[id] ?? ((id.startsWith('custom:') ? id.slice(7) : id) || 'Default provider');
}

/** Keep model settings out of the conversation until the user needs them. */
export function createModelPicker(onChange: (modelId: string) => void): (view: TileTabsView) => void {
  const trigger = document.getElementById('model-picker') as HTMLButtonElement;
  const summary = document.getElementById('model-summary')!;
  const panel = document.getElementById('model-settings')!;
  const provider = document.getElementById('provider') as HTMLSelectElement;
  const model = document.getElementById('model') as HTMLSelectElement;
  const apply = document.getElementById('apply-model') as HTMLButtonElement;
  const status = document.getElementById('model-status')!;
  let view: TileTabsView | null = null;
  let draft: string | null = null;
  let context = '';
  let pending = false;
  let catalog = '';

  function position(): void {
    panel.style.top = `${trigger.getBoundingClientRect().bottom + 8}px`;
  }
  panel.addEventListener('beforetoggle', (event) => {
    const opening = (event as ToggleEvent).newState === 'open';
    trigger.setAttribute('aria-expanded', String(opening));
    if (opening) position();
  });
  window.addEventListener('resize', position);

  function updateControls(): void {
    const choices = view?.models?.availableModels ?? [];
    const selected = choices.find((choice) => choice.id === draft);
    const enabled = !!view?.canChangeModel && !pending;
    provider.disabled = !enabled || new Set(choices.map((choice) => choice.provider)).size < 2;
    model.disabled = !enabled || choices.filter((choice) => choice.provider === selected?.provider).length < 2;
    apply.disabled = !enabled || !selected || draft === view?.models?.currentModelId;
    apply.textContent = pending ? 'Switching…' : 'Apply changes';
    status.textContent = pending ? 'Connecting to the selected model…' : view?.busy
      ? 'You can change models when this chat is idle.' : !view?.models
        ? 'This harness hasn’t shared model choices.' : 'Changes apply to this conversation.';
  }

  function fillModels(providerId: string): void {
    model.replaceChildren();
    for (const choice of view?.models?.availableModels.filter((choice) => choice.provider === providerId) ?? []) {
      model.add(new Option(modelName(choice), choice.id));
    }
    model.value = draft ?? '';
  }

  provider.addEventListener('change', () => {
    const choices = view?.models?.availableModels ?? [];
    const previous = choices.find((choice) => choice.id === draft);
    const available = choices.filter((choice) => choice.provider === provider.value);
    draft = (available.find((choice) => previous && modelName(choice) === modelName(previous)) ?? available[0])?.id ?? null;
    fillModels(provider.value);
    updateControls();
  });
  model.addEventListener('change', () => { draft = model.value; updateControls(); });
  apply.addEventListener('click', () => {
    if (apply.disabled || !draft) return;
    pending = true;
    updateControls();
    onChange(draft);
  });

  return (next) => {
    const previous = view;
    view = next;
    const models = next.models;
    const current = models?.availableModels.find((choice) => choice.id === models.currentModelId);
    const nextContext = `${next.activeIndex}:${next.count}:${models?.currentModelId ?? ''}`;
    // Preserve an uncommitted selection during unrelated chat status updates.
    if (context !== nextContext) { draft = current?.id ?? null; context = nextContext; }
    if (pending && (models?.currentModelId === draft || (previous?.busy && !next.busy))) pending = false;
    summary.textContent = current ? modelName(current) : next.model || 'Model settings';
    trigger.title = current ? `${providerName(current.provider)} · ${modelName(current)} — change model` : 'Conversation settings';
    const signature = JSON.stringify([models, draft]);
    if (signature !== catalog) {
      catalog = signature;
      provider.replaceChildren();
      for (const id of new Set(models?.availableModels.map((choice) => choice.provider) ?? [])) {
        provider.add(new Option(providerName(id), id));
      }
      const selected = models?.availableModels.find((choice) => choice.id === draft);
      if (selected) { provider.value = selected.provider; fillModels(selected.provider); }
      else {
        provider.add(new Option('Managed by harness', ''));
        model.replaceChildren(new Option(next.model || 'Not reported', ''));
      }
    }
    updateControls();
  };
}
