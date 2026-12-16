export type HarnessId = 'hermes' | 'freehand';

export function isHarnessId(value: unknown): value is HarnessId {
  return value === 'hermes' || value === 'freehand';
}

export function harnessLabel(id: HarnessId): string {
  return id === 'freehand' ? 'FreeHand' : 'Hermes';
}

/** Keep legacy Hermes bookmarks intact, with a separate namespace for other runtimes. */
export function harnessStateKey(profileId: string, harness: HarnessId = 'hermes'): string {
  return harness === 'hermes' ? profileId : `${harness}:${profileId}`;
}

const PREFIX = '[circe-agent-instructions-v1:';
const USER = '\n\nCurrent user message:\n';

export function withAgentInstructions(text: string, instructions: string): string {
  return instructions ? `${PREFIX}${instructions.length}]\n${instructions}${USER}${text}` : text;
}

/** Hide host-supplied identity instructions when a runtime replays user messages. */
export function withoutAgentInstructions(text: string): string {
  const header = /^\[circe-agent-instructions-v1:(\d{1,7})\]\n/.exec(text);
  if (!header) return text;
  const end = header[0].length + Number(header[1]);
  return text.slice(end, end + USER.length) === USER ? text.slice(end + USER.length) : text;
}
