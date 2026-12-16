import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HANDOFF_REQUEST,
  TileRegistry,
  type TileClient,
  type TileDeps,
  type TileWindow,
} from '../src/main/tiles';
import type { PermissionChoice, PermissionRequest } from '../src/main/acp';
import { FakeHermes, INSTALLED_EMPTY } from './fake/hermes';
import type { Character } from '../src/shared/types';
import type { TileMemory } from '../src/main/memory/service';
import { originalUserMessage, withPersonalContext } from '../src/shared/memoryPrompt';
import type { PreparedContext } from '../src/shared/context';
import type { HarnessId } from '../src/shared/harness';

const PALETTE = { bg: '#1e2952', border: '#c7d2fe', accent: '#a5b4fc' };

/** A PNG is identified by its 8-byte signature; these tests never need a real image. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

afterEach(() => vi.useRealTimers());

function character(profileId: string): Character {
  return {
    name: profileId,
    fullName: profileId,
    wiki: '',
    wikiPage: profileId,
    profileId,
    tagline: '',
    palette: PALETTE,
    why: '',
    fandom: '',
    voice: '',
  intro: '',
    greeting: '',
    voiceCheck: '',
  };
}

/**
 * Drains the microtask queue. `restoreOrCreateSession`'s "resume a prior
 * session" branch is several `await`s deep (a file read, an `isCurrent`
 * check, another) before it reaches `await tileReady` — a test that fires the
 * window's `closed` event immediately, before any of those microtasks run,
 * never gets the code there at all: the map deletion that same event triggers
 * makes the *outer* `isCurrent()` check (the one guarding entry into that
 * branch) return early, and `tileReady` is never awaited in the first place.
 * `setImmediate` is a macrotask, so by the time it fires every microtask
 * queued so far — including that whole chain — has drained, and execution is
 * actually parked at `await tileReady`, which is the state this needs.
 */
async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

/** Seeds `circe/state.json` as if a previous launch had already saved a session. */
function withSavedSession(hermes: FakeHermes, profileId: string, sessionId: string): void {
  hermes.files.set(
    'circe/state.json',
    JSON.stringify({
      version: 1,
      profiles: { [profileId]: { tabs: [sessionId], activeIndex: 0 } },
    }),
  );
}

/** A window that records what it was sent and lets a test fire its events. */
class FakeWindow implements TileWindow {
  readonly sent: Array<{ channel: string; payload: unknown }> = [];
  destroyed = false;
  shown = 0;
  focused = 0;
  minimized = false;
  restored = 0;
  closeCalls = 0;
  readonly sender = {};
  /**
   * Simulates the real-world gap between a window's `closed` event firing and
   * its `isDestroyed()` reporting true — Electron does not guarantee these are
   * atomic. `isCurrent()` is the guard that has to hold even when this lags;
   * `emit()`'s own `isDestroyed()` check is not enough on its own.
   */
  lagDestroy = false;
  private loaded: Array<() => void> = [];
  private failed: Array<() => void> = [];
  private closedCbs: Array<() => void> = [];

  send(channel: string, payload: unknown): void {
    this.sent.push({ channel, payload });
  }
  isDestroyed(): boolean {
    return this.lagDestroy ? false : this.destroyed;
  }
  close(): void {
    this.closeCalls++;
    this.fireClosed();
  }
  show(): void {
    this.shown++;
  }
  focus(): void {
    this.focused++;
  }
  isMinimized(): boolean {
    return this.minimized;
  }
  restore(): void {
    this.restored++;
  }
  ownsSender(s: unknown): boolean {
    return s === this.sender;
  }
  onceLoaded(cb: () => void): void {
    this.loaded.push(cb);
  }
  onceFailedLoad(cb: () => void): void {
    this.failed.push(cb);
  }
  onceClosed(cb: () => void): void {
    this.closedCbs.push(cb);
  }

  fireLoaded(): void {
    this.loaded.splice(0).forEach((cb) => cb());
  }
  fireFailedLoad(): void {
    this.failed.splice(0).forEach((cb) => cb());
  }
  fireClosed(): void {
    this.destroyed = true;
    this.closedCbs.splice(0).forEach((cb) => cb());
  }
  /** Only the payloads of `tile:update`, which is where circe/* events ride. */
  updates(): Array<Record<string, unknown>> {
    return this.sent
      .filter((s) => s.channel === 'tile:update')
      .map((s) => s.payload as Record<string, unknown>);
  }
  /** Only the payloads of `tile:character`, which carries a live re-theme. */
  characters(): Character[] {
    return this.sent
      .filter((s) => s.channel === 'tile:character')
      .map((s) => s.payload as Character);
  }
  /** Only the text of `tile:opening`, which is where prose reaches the tile. */
  openings(): string[] {
    return this.sent.filter((s) => s.channel === 'tile:opening').map((s) => s.payload as string);
  }
  /** Only the payloads of `tile:avatar`, which carries the profile's face or null. */
  avatars(): Array<string | null> {
    return this.sent
      .filter((s) => s.channel === 'tile:avatar')
      .map((s) => s.payload as string | null);
  }
  tabs(): Array<{ count: number; activeIndex: number; busy: boolean; supported: boolean }> {
    return this.sent
      .filter((s) => s.channel === 'tile:tabs')
      .map((s) => s.payload as { count: number; activeIndex: number; busy: boolean; supported: boolean });
  }
}

class FakeClient implements TileClient {
  harness: HarnessId = 'hermes';
  readonly models = new Map<string, string>();
  modelForSession(sessionId: string): string | null {
    return this.models.get(sessionId) ?? null;
  }
  canLoadSession = false;
  canListSessions = false;
  started = false;
  stopped = 0;
  readonly prompts: Array<{ sessionId: string; text: string }> = [];
  readonly loads: string[] = [];
  /** How many times this client's own `newSession` was actually called. */
  newSessionCalls = 0;
  /**
   * Armed by the harness at construction, never set afterwards: `launch` calls
   * `start()` before it returns to the test, so a test that assigns this after
   * calling `launch` would arm a gun already fired.
   */
  constructor(readonly startError: Error | null = null) {}
  /** Resolves `prompt`; a test can hold a turn open by not calling it. */
  private promptResolvers: Array<{ sessionId: string; resolve: () => void }> = [];
  /**
   * `start()` waits on this until `releaseStart()` is called, so a test can
   * keep a launch genuinely in flight — mid-`await` — while a second launch
   * for the same profile runs to completion, which is the only way to observe
   * what a superseded launch would have done if `isCurrent()` did not exist.
   */
  private startGate: Promise<void> = Promise.resolve();
  private releaseStartFn: (() => void) | null = null;
  onUpdate: (sessionId: string, update: Record<string, unknown>) => void = () => {};
  onExit: (code: number | null) => void = () => {};
  onPermission: (request: PermissionRequest) => Promise<PermissionChoice> = async () => 'deny';
  private nextSession = 1;

  holdStart(): void {
    this.startGate = new Promise((resolve) => {
      this.releaseStartFn = resolve;
    });
  }
  releaseStart(): void {
    this.releaseStartFn?.();
    this.releaseStartFn = null;
  }

  async start(): Promise<void> {
    await this.startGate;
    if (this.startError) throw this.startError;
    this.started = true;
  }
  stop(): void {
    this.stopped++;
  }
  async newSession(): Promise<string> {
    this.newSessionCalls++;
    return `session-${this.nextSession++}`;
  }
  async loadSession(sessionId: string): Promise<boolean> {
    this.loads.push(sessionId);
    return true;
  }
  async listSessions(): Promise<string[] | null> {
    return null;
  }
  prompt(sessionId: string, text: string): Promise<void> {
    this.prompts.push({ sessionId, text });
    return new Promise((resolve) => {
      this.promptResolvers.push({ sessionId, resolve });
    });
  }
  finishTurn(sessionId?: string): void {
    const index = sessionId ? this.promptResolvers.findIndex((p) => p.sessionId === sessionId) : 0;
    if (index >= 0) this.promptResolvers.splice(index, 1)[0]?.resolve();
  }
}

interface Harness {
  deps: TileDeps;
  registry: TileRegistry;
  windows: FakeWindow[];
  clients: FakeClient[];
  hermes: FakeHermes;
  /** The cascade `index` each `createWindow` call was given, in call order. */
  indices: number[];
  /**
   * Arms the *next* client `createClient` produces, then resets. Necessary
   * because `launch` creates and starts a client synchronously, before its
   * promise is ever returned to the test — arming a client after the test
   * already holds a reference to it would be arming a gun already fired.
   */
  armNext(opts: { startError?: Error | null; holdStart?: boolean }): void;
}

/**
 * `startError` arms the *first* client to fail its handshake — kept as a
 * constructor argument for the existing "cannot reach its agent" tests.
 * `armNext` on the returned harness covers every other per-launch arming.
 */
function harness(startError: Error | null = null, memory?: TileMemory): Harness {
  const windows: FakeWindow[] = [];
  const clients: FakeClient[] = [];
  const hermes = new FakeHermes(INSTALLED_EMPTY);
  const indices: number[] = [];
  let nextStartError = startError;
  let nextHoldStart = false;
  const deps: TileDeps = {
    hermes,
    memory,
    createWindow: (_character, _profileId, index) => {
      const w = new FakeWindow();
      windows.push(w);
      indices.push(index);
      return w;
    },
    createClient: (opts) => {
      const c = new FakeClient(nextStartError);
      if (nextHoldStart) c.holdStart();
      nextStartError = null;
      nextHoldStart = false;
      c.onUpdate = opts.onUpdate;
      c.onExit = opts.onExit;
      c.onPermission = opts.onPermission;
      clients.push(c);
      return c;
    },
  };
  return {
    deps,
    registry: new TileRegistry(deps),
    windows,
    clients,
    hermes,
    indices,
    armNext(opts) {
      if ('startError' in opts) nextStartError = opts.startError ?? null;
      if ('holdStart' in opts) nextHoldStart = opts.holdStart ?? false;
    },
  };
}

/** Launches and lets the window finish loading, which is the happy path. */
async function launched(h: Harness, profileId = 'default'): Promise<void> {
  const launch = h.registry.launch(character(profileId), profileId);
  h.windows[h.windows.length - 1]!.fireLoaded();
  await launch;
}

describe('per-agent harness selection', () => {
  function multiHarness() {
    const h = harness();
    const choices = new Map<string, HarnessId>();
    const create = h.deps.createClient;
    h.deps.createClient = (opts) => {
      const client = create(opts) as FakeClient;
      client.harness = choices.get(opts.profileId) ?? 'hermes';
      client.canLoadSession = true;
      return client;
    };
    h.deps.selectHarness = vi.fn(async (profile, id) => { choices.set(profile, id); });
    return h;
  }

  async function switchTo(h: Harness, id: HarnessId): Promise<void> {
    const switching = h.registry.changeHarness('default', id);
    await flushMicrotasks();
    h.windows.at(-1)!.fireLoaded();
    await switching;
  }

  it('runs different harnesses side by side and restores each backend’s own tabs', async () => {
    const h = multiHarness();
    h.hermes.files.set('circe/state.json', JSON.stringify({ version: 1, profiles: {
      default: { tabs: ['hermes-saved'], activeIndex: 0, titles: { 'hermes-saved': 'Hermes work' } },
      'freehand:default': { tabs: ['freehand-saved'], activeIndex: 0, titles: { 'freehand-saved': 'FreeHand work' } },
    } }));
    await launched(h);
    await launched(h, 'ford');
    await switchTo(h, 'freehand');
    expect(h.clients[2]!.loads).toEqual(['freehand-saved']);
    expect(h.registry.harnessForProfile('default')).toBe('freehand');
    expect(h.registry.harnessForProfile('ford')).toBe('hermes');
    expect(h.clients[1]!.stopped).toBe(0);
    expect(h.windows[2]!.tabs().at(-1)).toMatchObject({ harness: 'freehand', titles: ['FreeHand work'] });
    await h.registry.newTab('default');
    const state = JSON.parse(h.hermes.files.get('circe/state.json')!);
    expect(state.profiles.default.tabs).toEqual(['hermes-saved']);
    expect(state.profiles['freehand:default'].tabs).toHaveLength(2);
    await switchTo(h, 'hermes');
    expect(h.clients[3]!.loads).toEqual(['hermes-saved']);
    expect(h.windows[3]!.tabs().at(-1)).toMatchObject({ harness: 'hermes', titles: ['Hermes work'] });
  });

  it('refuses to switch during a running turn and retains the current backend on validation failure', async () => {
    const h = multiHarness();
    await launched(h);
    const turn = h.registry.prompt('default', 'Do some work');
    expect(h.registry.canChangeHarness('default')).toBe(false);
    await h.registry.changeHarness('default', 'freehand');
    expect(h.deps.selectHarness).not.toHaveBeenCalled();
    h.clients[0]!.finishTurn();
    await turn;
    h.deps.selectHarness = vi.fn().mockRejectedValue(new Error('FreeHand is unavailable'));
    await h.registry.changeHarness('default', 'freehand');
    expect(h.clients[0]!.stopped).toBe(0);
    expect(h.registry.harnessForProfile('default')).toBe('hermes');
    expect(h.registry.canChangeHarness('default')).toBe(true);
    expect(h.windows[0]!.openings().at(-1)).toContain('FreeHand is unavailable');
  });

  it('does not send messages or accept another switch while selection is being saved', async () => {
    const h = multiHarness();
    await launched(h);
    let fail!: (error: Error) => void;
    h.deps.selectHarness = () => new Promise((_resolve, reject) => { fail = reject; });
    const switching = h.registry.changeHarness('default', 'freehand');
    await flushMicrotasks();
    await h.registry.prompt('default', 'A message during switching');
    expect(h.clients[0]!.prompts).toEqual([]);
    expect(h.registry.canChangeHarness('default')).toBe(false);
    expect(h.windows[0]!.openings().at(-1)).toContain('was not sent');
    fail(new Error('write failed'));
    await switching;
    expect(h.registry.canChangeHarness('default')).toBe(true);
  });
});

describe('launching a tile', () => {
  it('creates one window and one client, and starts the client', async () => {
    const h = harness();
    await launched(h);

    expect(h.windows).toHaveLength(1);
    expect(h.clients).toHaveLength(1);
    expect(h.clients[0]!.started).toBe(true);
  });

  it('paints the greeting once the renderer has loaded, not before', async () => {
    const h = harness();
    const launch = h.registry.launch(character('default'), 'default', 'Hello.');
    const win = h.windows[0]!;

    expect(win.openings()).toEqual([]); // queued, not sent

    win.fireLoaded();
    await launch;

    expect(win.openings()).toEqual(['Hello.']);
  });

  it('does not replay the greeting when reopened without one', async () => {
    const h = harness();
    const first = h.registry.launch(character('default'), 'default', 'Hello.');
    h.windows[0]!.fireLoaded();
    await first;
    expect(h.windows[0]!.openings()).toEqual(['Hello.']); // sanity: it did greet the first time

    h.registry.close('default');
    await launched(h); // reopened with no greeting

    expect(h.windows[1]!.openings()).toEqual([]);
  });

  it('opens a session and persists it', async () => {
    const h = harness();
    await launched(h);

    expect(h.registry.openProfileIds()).toEqual(['default']);
    // Persisted only if `restoreOrCreateSession` actually ran and opened one —
    // `openProfileIds()` alone would pass even if it were never called.
    expect(h.hermes.files.has('circe/state.json')).toBe(true);
  });

  it('gives each profile its own window and client', async () => {
    const h = harness();
    await launched(h, 'default');
    await launched(h, 'ford');

    expect(h.windows).toHaveLength(2);
    expect(h.clients).toHaveLength(2);
    expect(h.registry.openProfileIds().sort()).toEqual(['default', 'ford']);
  });
});

describe('conversation tabs', () => {
  async function launchedWithTabs(h: Harness): Promise<void> {
    const launch = h.registry.launch(character('default'), 'default');
    h.clients[0]!.canLoadSession = true;
    h.windows[0]!.fireLoaded();
    await launch;
  }

  it('routes image attachments to the active session', async () => {
    const h = harness();
    await launchedWithTabs(h);
    await h.registry.newTab('default');
    const prompt = vi.spyOn(h.clients[0]!, 'prompt').mockResolvedValue();
    const image = { type: 'image' as const, mimeType: 'image/png', data: 'aGVsbG8=' };
    await h.registry.prompt('default', { text: 'Describe this', images: [image] });
    expect(prompt).toHaveBeenCalledWith('session-2', 'Describe this', [image]);
  });

  it('routes non-image files to the active agent as readable local paths', async () => {
    const h = harness();
    await launchedWithTabs(h);
    await h.registry.newTab('default');
    const prompt = vi.spyOn(h.clients[0]!, 'prompt').mockResolvedValue();
    const file = { type: 'file', name: 'notes.txt', path: '/tmp/My Notes/notes.txt' };
    await h.registry.prompt('default', { text: '', images: [], files: [file] });
    expect(prompt).toHaveBeenCalledWith('session-2',
      'Attached local file (read it with your file tools):\n\n' + JSON.stringify({ name: file.name, path: file.path }), []);
    expect(h.windows[0]!.sent.filter((event) => event.channel === 'tile:tabs').at(-1)?.payload).toMatchObject({
      titles: ['', 'notes.txt'],
    });
  });

  it('routes a mixed batch of files and images together to the active session', async () => {
    const h = harness();
    await launchedWithTabs(h);
    await h.registry.newTab('default');
    const prompt = vi.spyOn(h.clients[0]!, 'prompt').mockResolvedValue();
    const images = [
      { type: 'image' as const, mimeType: 'image/png', data: 'aGVsbG8=' },
      { type: 'image' as const, mimeType: 'image/jpeg', data: 'aGVsbG8=' },
    ];
    const files = [
      { type: 'file' as const, name: 'notes.txt', path: '/tmp/notes.txt' },
      { type: 'file' as const, name: 'report.pdf', path: '/tmp/report.pdf' },
    ];
    await h.registry.prompt('default', { text: 'Compare these', images, files });
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(prompt).toHaveBeenCalledWith('session-2',
      'Compare these\n\nAttached local files (read them with your file tools):\n\n' +
      files.map(({ name, path }) => JSON.stringify({ name, path })).join('\n\n'), images);
  });

  it('delivers an image typed before the session finishes opening', async () => {
    const h = harness();
    const launch = h.registry.launch(character('default'), 'default');
    const prompt = vi.spyOn(h.clients[0]!, 'prompt').mockResolvedValue();
    const image = { type: 'image' as const, mimeType: 'image/png', data: 'aGVsbG8=' };
    await h.registry.prompt('default', { text: '', images: [image] });
    expect(prompt).not.toHaveBeenCalled();
    h.windows[0]!.fireLoaded();
    await launch;
    expect(prompt).toHaveBeenCalledWith('session-1', '', [image]);
  });

  it('rejects invalid image IPC payloads without sending a prompt', async () => {
    const h = harness();
    await launchedWithTabs(h);
    await h.registry.prompt('default', { text: 'hi', images: [{ type: 'image', data: 'bad' }] });
    expect(h.clients[0]!.prompts).toEqual([]);
    expect(h.windows[0]!.openings().at(-1)).toContain('Your message was not sent');
  });

  it('shows the restored conversation as the first tab', async () => {
    const h = harness();
    await launchedWithTabs(h);

    expect(h.windows[0]!.tabs().at(-1)).toEqual({
      harness: 'hermes',
      canChangeHarness: false,
      count: 1,
      canCreate: true,
      canSwitch: true,
      canClose: true,
      titles: [''],
      yolo: false,
      model: null,
      activeIndex: 0,
      busy: false,
      supported: true,
    });
  });

  it('shows the active conversation model and updates it on tab switches', async () => {
    const h = harness();
    const launch = h.registry.launch(character('default'), 'default');
    h.clients[0]!.canLoadSession = true;
    h.clients[0]!.models.set('session-1', 'First model');
    h.clients[0]!.models.set('session-2', 'Second model');
    h.windows[0]!.fireLoaded();
    await launch;
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ model: 'First model' });
    await h.registry.newTab('default');
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ model: 'Second model' });
    await h.registry.switchTab('default', 0);
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ model: 'First model' });
    await h.registry.newTab('default');
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ model: null });
  });

  it('names each tab from its first prompt and restores the name after reopening', async () => {
    const h = harness();
    await launchedWithTabs(h);
    const first = h.registry.prompt('default', '  Plan a trip\n to London  ');
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ titles: ['Plan trip'] });
    h.clients[0]!.finishTurn();
    await first;
    const later = h.registry.prompt('default', 'Actually, Paris');
    h.clients[0]!.finishTurn();
    await later;
    await h.registry.newTab('default');
    const second = h.registry.prompt('default', 'Fix the kitchen sink');
    h.clients[0]!.finishTurn();
    await second;
    await flushMicrotasks();
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({
      titles: ['Plan trip', 'Fix kitchen'],
    });
    h.registry.close('default');
    const reopened = h.registry.launch(character('default'), 'default');
    h.clients[1]!.canLoadSession = true;
    h.windows[1]!.fireLoaded();
    await reopened;
    expect(h.windows[1]!.tabs().at(-1)).toMatchObject({
      titles: ['Plan trip', 'Fix kitchen'],
    });
  });

  it('shortens saved titles and preserves continuation numbers on reopening', async () => {
    const h = harness();
    await launchedWithTabs(h);
    h.registry.close('default');
    const state = JSON.parse(h.hermes.files.get('circe/state.json')!);
    state.profiles.default.titles = { 'session-1': 'Plan the garden for next spring · 3' };
    h.hermes.files.set('circe/state.json', JSON.stringify(state));
    const reopening = h.registry.launch(character('default'), 'default');
    h.clients[1]!.canLoadSession = true;
    h.windows[1]!.fireLoaded();
    await reopening;
    expect(h.windows[1]!.tabs().at(-1)).toMatchObject({ titles: ['Plan garden · 3'] });
    expect(JSON.parse(h.hermes.files.get('circe/state.json')!).profiles.default.titles)
      .toEqual({ 'session-1': 'Plan garden · 3' });
  });

  it('names a prompt queued during startup without losing the saved tab', async () => {
    const h = harness();
    h.armNext({ holdStart: true });
    const launch = h.registry.launch(character('default'), 'default');
    h.clients[0]!.canLoadSession = true;
    h.windows[0]!.fireLoaded();
    await h.registry.prompt('default', 'Review my first draft');
    h.clients[0]!.releaseStart();
    await flushMicrotasks();
    h.clients[0]!.finishTurn();
    await launch;
    await flushMicrotasks();
    expect(JSON.parse(h.hermes.files.get('circe/state.json')!).profiles.default).toMatchObject({
      tabs: ['session-1'], titles: { 'session-1': 'Review first' },
    });
  });

  it('bounds long titles without cutting an emoji in half', async () => {
    const h = harness();
    await launchedWithTabs(h);
    const sending = h.registry.prompt('default', '😀'.repeat(60));
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ titles: ['😀'.repeat(23) + '…'] });
    h.clients[0]!.finishTurn();
    await sending;
  });

  it('creates a blank conversation and persists both tabs', async () => {
    const h = harness();
    await launchedWithTabs(h);

    await h.registry.newTab('default');

    expect(h.clients[0]!.newSessionCalls).toBe(2);
    expect(h.windows[0]!.updates()).toContainEqual({ sessionUpdate: 'circe/tab-reset' });
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ count: 2, activeIndex: 1, busy: false });
    expect(JSON.parse(h.hermes.files.get('circe/state.json')!)).toEqual({
      version: 1,
      profiles: { default: { tabs: ['session-1', 'session-2'], activeIndex: 1 } },
    });
  });

  it('starts fresh with a model-written handoff and preserves the old tab', async () => {
    const h = harness();
    await launchedWithTabs(h);

    const rollover = h.registry.rollover('default');
    expect(h.windows[0]!.updates()).toContainEqual({ sessionUpdate: 'circe/handoff-start' });
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ canSwitch: false });
    expect(h.clients[0]!.prompts).toEqual([
      { sessionId: 'session-1', text: HANDOFF_REQUEST },
    ]);

    h.clients[0]!.onUpdate('session-1', {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Goal: finish the context meter. Next: run tests.' },
    });
    h.clients[0]!.finishTurn();
    await flushMicrotasks();

    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ count: 2, activeIndex: 1 });
    expect(h.windows[0]!.openings()).toContain('Started fresh with a handoff from Chat 1.');
    expect(h.clients[0]!.prompts[1]).toMatchObject({ sessionId: 'session-2' });
    expect(h.clients[0]!.prompts[1]!.text).toContain('Goal: finish the context meter');
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({
      titles: ['', 'Goal: finish · 2'],
    });

    h.clients[0]!.finishTurn();
    await rollover;
  });

  it('names and persists successive context continuations without renaming them on the next prompt', async () => {
    const h = harness();
    await launchedWithTabs(h);
    const initial = h.registry.prompt('default', 'Plan the garden');
    h.clients[0]!.finishTurn();
    await initial;

    for (const [source, target, title] of [
      ['session-1', 'session-2', 'Plan garden · 2'],
      ['session-2', 'session-3', 'Plan garden · 3'],
    ]) {
      const rollover = h.registry.rollover('default');
      h.clients[0]!.onUpdate(source!, {
        sessionUpdate: 'agent_message_chunk', content: { text: 'Goal: choose plants. Next: measure the beds.' },
      });
      h.clients[0]!.finishTurn(source);
      await flushMicrotasks();
      expect(JSON.parse(h.hermes.files.get('circe/state.json')!).profiles.default.titles[target!]).toBe(title);
      h.clients[0]!.finishTurn(target);
      await rollover;
    }
    const next = h.registry.prompt('default', 'Use native plants');
    h.clients[0]!.finishTurn();
    await next;
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({
      titles: ['Plan garden', 'Plan garden · 2', 'Plan garden · 3'],
    });
    h.registry.close('default');
    const reopening = h.registry.launch(character('default'), 'default');
    h.clients[1]!.canLoadSession = true;
    h.windows[1]!.fireLoaded();
    await reopening;
    expect(h.windows[1]!.tabs().at(-1)).toMatchObject({
      titles: ['Plan garden', 'Plan garden · 2', 'Plan garden · 3'],
    });
  });

  it('keeps the current conversation when the agent produces no handoff', async () => {
    const h = harness();
    await launchedWithTabs(h);

    const rollover = h.registry.rollover('default');
    h.clients[0]!.finishTurn();
    await rollover;

    expect(h.clients[0]!.newSessionCalls).toBe(1);
    expect(h.windows[0]!.updates()).toContainEqual({ sessionUpdate: 'circe/handoff-failed' });
    expect(h.windows[0]!.openings().at(-1)).toContain('kept this conversation open');
  });

  it('clears the active conversation in place without adding a tab', async () => {
    const h = harness();
    await launchedWithTabs(h);
    await h.registry.newTab('default');

    await h.registry.clearTab('default');

    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ count: 2, activeIndex: 1 });
    expect(JSON.parse(h.hermes.files.get('circe/state.json')!).profiles.default).toEqual({
      tabs: ['session-1', 'session-3'],
      activeIndex: 1,
    });
  });

  it('replays a selected tab and remembers it across restarts', async () => {
    const h = harness();
    await launchedWithTabs(h);
    await h.registry.newTab('default');

    await h.registry.switchTab('default', 0);

    expect(h.clients[0]!.loads).toEqual(['session-1']);
    expect(h.windows[0]!.updates().slice(-3)).toEqual([
      { sessionUpdate: 'circe/tab-reset' },
      { sessionUpdate: 'circe/replay-start' },
      { sessionUpdate: 'circe/replay-end' },
    ]);
    expect(JSON.parse(h.hermes.files.get('circe/state.json')!).profiles.default).toEqual({
      tabs: ['session-1', 'session-2'],
      activeIndex: 0,
    });
  });

  it('closes an inactive tab without deleting or reloading a Hermes session', async () => {
    const h = harness();
    await launchedWithTabs(h);
    await h.registry.newTab('default');

    await h.registry.closeTab('default', 0);

    expect(h.clients[0]!.loads).toEqual([]);
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ count: 1, activeIndex: 0 });
    expect(JSON.parse(h.hermes.files.get('circe/state.json')!).profiles.default).toEqual({
      tabs: ['session-2'],
      activeIndex: 0,
    });
  });

  it('replays the neighbouring conversation when the active tab closes', async () => {
    const h = harness();
    await launchedWithTabs(h);
    await h.registry.newTab('default');

    await h.registry.closeTab('default', 1);

    expect(h.clients[0]!.loads).toEqual(['session-1']);
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ count: 1, activeIndex: 0 });
    expect(JSON.parse(h.hermes.files.get('circe/state.json')!).profiles.default.tabs).toEqual([
      'session-1',
    ]);
  });

  it('replaces the last closed tab with a new blank conversation', async () => {
    const h = harness();
    await launchedWithTabs(h);

    await h.registry.closeTab('default', 0);

    expect(h.clients[0]!.newSessionCalls).toBe(2);
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ count: 1, activeIndex: 0 });
    expect(JSON.parse(h.hermes.files.get('circe/state.json')!).profiles.default.tabs).toEqual([
      'session-2',
    ]);
  });

  it.each(['inactive', 'active', 'last'] as const)('closes the %s tab during a running response', async (kind) => {
    const h = harness();
    await launchedWithTabs(h);
    if (kind === 'active') await h.registry.newTab('default');
    const turn = h.registry.prompt('default', 'Keep working');
    if (kind === 'inactive') await h.registry.newTab('default');
    const runningSession = kind === 'active' ? 'session-2' : 'session-1';
    const closingIndex = kind === 'active' ? 1 : 0;
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ busy: true, canClose: true });

    await h.registry.closeTab('default', closingIndex);

    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ count: 1, activeIndex: 0, canClose: true });
    const expectedSession = kind === 'active' ? 'session-1' : 'session-2';
    expect(JSON.parse(h.hermes.files.get('circe/state.json')!).profiles.default.tabs).toEqual([expectedSession]);
    const before = h.windows[0]!.updates().length;
    h.clients[0]!.onUpdate(runningSession, { sessionUpdate: 'agent_message_chunk', content: { text: 'Still working' } });
    h.clients[0]!.finishTurn(runningSession);
    await turn;
    expect(h.windows[0]!.updates()).toHaveLength(before);
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ busy: false, canClose: true });
  });

  it('keeps a pending permission answerable after closing its tab', async () => {
    const h = harness();
    await launchedWithTabs(h);
    const answer = h.clients[0]!.onPermission({
      id: 42, sessionId: 'session-1', description: 'Read file', command: 'cat notes.txt',
    });
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ busy: true, canClose: true });
    await h.registry.closeTab('default', 0);
    expect(JSON.parse(h.hermes.files.get('circe/state.json')!).profiles.default.tabs).toEqual(['session-2']);
    h.registry.answerPermission('default', 42, 'allow_once');
    expect(await answer).toBe('allow_once');
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ busy: false, canClose: true });
  });

  it('starts and uses a new tab while the previous conversation keeps processing', async () => {
    const h = harness();
    await launchedWithTabs(h);
    const first = h.registry.prompt('default', 'Research the garden');
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ busy: true, canCreate: true });
    await h.registry.newTab('default');
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ count: 2, activeIndex: 1, canCreate: true });
    const second = h.registry.prompt('default', 'Plan dinner');
    expect(h.clients[0]!.prompts.map((p) => p.sessionId)).toEqual(['session-1', 'session-2']);
    const before = h.windows[0]!.updates().length;
    h.clients[0]!.onUpdate('session-1', { sessionUpdate: 'agent_message_chunk', content: { text: 'Background reply' } });
    h.clients[0]!.finishTurn('session-1');
    await first;
    expect(h.windows[0]!.updates()).toHaveLength(before);
    h.clients[0]!.finishTurn('session-2');
    await second;
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ busy: false, canCreate: true });
    await h.registry.switchTab('default', 0);
    expect(h.clients[0]!.loads).toEqual(['session-1']);
  });

  it('shows the new tab immediately and keeps background replies out while it starts', async () => {
    const h = harness();
    await launchedWithTabs(h);
    const turn = h.registry.prompt('default', 'Keep going');
    let create!: (id: string) => void;
    h.clients[0]!.newSession = () => new Promise((resolve) => { create = resolve; });
    const creating = h.registry.newTab('default');
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ canCreate: false, canClose: false, canSwitch: false });
    await h.registry.closeTab('default', 0);
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ count: 2, activeIndex: 1, titles: ['Keep going', 'Starting…'] });
    const update = { sessionUpdate: 'agent_message_chunk', content: { text: 'Still here' } };
    h.clients[0]!.onUpdate('session-1', update);
    expect(h.windows[0]!.updates()).not.toContainEqual(update);
    create('session-2');
    await creating;
    h.clients[0]!.finishTurn();
    await turn;
  });

  it('queues prompts for the new session without clearing their bubbles when ready', async () => {
    const h = harness();
    await launchedWithTabs(h);
    let create!: (id: string) => void;
    h.clients[0]!.newSession = () => new Promise((resolve) => { create = resolve; });
    const creating = h.registry.newTab('default');
    const resets = h.windows[0]!.updates().filter((u) => u.sessionUpdate === 'circe/tab-reset').length;
    await h.registry.prompt('default', 'New topic');
    expect(h.clients[0]!.prompts).toEqual([]);
    expect(JSON.parse(h.hermes.files.get('circe/state.json')!).profiles.default.tabs).toEqual(['session-1']);
    create('session-2');
    await flushMicrotasks();
    expect(h.clients[0]!.prompts).toEqual([{ sessionId: 'session-2', text: 'New topic' }]);
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ count: 2, activeIndex: 1, canCreate: true });
    expect(h.windows[0]!.updates().filter((u) => u.sessionUpdate === 'circe/tab-reset')).toHaveLength(resets);
    h.clients[0]!.finishTurn('session-2');
    await creating;
  });

  it('restores the previous tab on creation failure without sending queued prompts to it', async () => {
    const h = harness();
    await launchedWithTabs(h);
    let reject!: (error: Error) => void;
    h.clients[0]!.newSession = () => new Promise((_, fail) => { reject = fail; });
    const creating = h.registry.newTab('default');
    await h.registry.prompt('default', 'Only for the new conversation');
    reject(new Error('offline'));
    await creating;
    expect(h.clients[0]!.prompts).toEqual([]);
    expect(h.clients[0]!.loads).toEqual(['session-1']);
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ count: 1, activeIndex: 0, canCreate: true });
    expect(h.windows[0]!.updates()).toContainEqual({ sessionUpdate: 'circe/unsent-prompts', held: ['Only for the new conversation'] });
    expect(h.windows[0]!.openings().at(-1)).toContain('were not sent');
  });

  it('labels background approvals and keeps them answerable after opening another tab', async () => {
    const h = harness();
    await launchedWithTabs(h);
    const turn = h.registry.prompt('default', 'Research the garden');
    await h.registry.newTab('default');
    const answer = h.clients[0]!.onPermission({
      id: 42, sessionId: 'session-1', description: 'Read file', command: 'cat notes.txt',
    });
    expect(h.windows[0]!.updates()).toContainEqual({
      sessionUpdate: 'circe/permission', id: 42, description: 'Read file',
      command: 'cat notes.txt', conversation: 'Research garden',
    });
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ canCreate: false });
    await h.registry.newTab('default');
    expect(h.clients[0]!.newSessionCalls).toBe(2);
    h.registry.answerPermission('default', 42, 'allow_once');
    expect(await answer).toBe('allow_once');
    h.clients[0]!.finishTurn();
    await turn;
  });

  it('identifies which background conversation failed', async () => {
    const h = harness();
    await launchedWithTabs(h);
    let fail!: (error: Error) => void;
    h.clients[0]!.prompt = () => new Promise((_resolve, reject) => { fail = reject; });
    const turn = h.registry.prompt('default', 'Research the garden');
    await h.registry.newTab('default');
    fail(new Error('Connection lost'));
    await turn;
    expect(h.windows[0]!.openings()).toContain("In Research garden: Your message wasn't sent. (Connection lost)");
  });

  it('switches conversations while a turn runs and isolates background updates', async () => {
    const h = harness();
    await launchedWithTabs(h);
    await h.registry.newTab('default');
    const turn = h.registry.prompt('default', 'hello');

    await h.registry.switchTab('default', 0);

    expect(h.clients[0]!.loads).toEqual(['session-1']);
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ activeIndex: 0, busy: true, canSwitch: true });
    const before = h.windows[0]!.updates().length;
    h.clients[0]!.onUpdate('session-2', { sessionUpdate: 'agent_message_chunk', content: { text: 'Background reply' } });
    h.clients[0]!.finishTurn();
    await turn;
    expect(h.windows[0]!.updates()).toHaveLength(before);
    expect(h.windows[0]!.tabs().at(-1)?.busy).toBe(false);
  });

  it('keeps the prior conversation usable when creating a tab fails', async () => {
    const h = harness();
    await launchedWithTabs(h);
    h.clients[0]!.newSession = async () => {
      throw new Error('could not create session');
    };

    await h.registry.newTab('default');
    const turn = h.registry.prompt('default', 'still here?');

    expect(h.clients[0]!.prompts).toEqual([{ sessionId: 'session-1', text: 'still here?' }]);
    h.clients[0]!.finishTurn();
    await turn;
  });

  it('does not lose one profile’s tabs when two tiles save at once', async () => {
    const h = harness();
    const first = h.registry.launch(character('default'), 'default');
    h.clients[0]!.canLoadSession = true;
    h.windows[0]!.fireLoaded();
    await first;
    const second = h.registry.launch(character('ford'), 'ford');
    h.clients[1]!.canLoadSession = true;
    h.windows[1]!.fireLoaded();
    await second;

    await Promise.all([h.registry.newTab('default'), h.registry.newTab('ford')]);

    expect(JSON.parse(h.hermes.files.get('circe/state.json')!).profiles).toEqual({
      default: { tabs: ['session-1', 'session-2'], activeIndex: 1 },
      ford: { tabs: ['session-1', 'session-2'], activeIndex: 1 },
    });
  });
});

// The tile is a window of its own, not the wizard's meet screen, and it reads
// the same stored face on its own channel (`tile:avatar`) because a base64
// PNG does not fit in the window URL alongside the rest of the character.
describe('sending the tile its avatar', () => {
  it('sends the profile’s face once the tile has loaded', async () => {
    const h = harness();
    h.hermes.bytes.set('avatar.png', PNG);
    await launched(h);
    await flushMicrotasks();

    expect(h.windows[0]!.avatars()).toEqual([expect.stringMatching(/^data:image\/png;base64,/)]);
  });

  // The ordinary case: most profiles have no face, and that must not be an
  // error — the renderer falls back to initials on a null, never a thrown
  // exception.
  it('sends null when the profile has no face', async () => {
    const h = harness();
    await launched(h);
    await flushMicrotasks();

    expect(h.windows[0]!.avatars()).toEqual([null]);
  });

  it('resends the avatar when the tile is re-themed', async () => {
    const h = harness();
    await launched(h);
    await flushMicrotasks();
    h.hermes.bytes.set('avatar.png', PNG);

    h.registry.retheme('default', { ...character('default'), name: 'Renamed' });
    await flushMicrotasks();

    expect(h.windows[0]!.avatars()).toEqual([null, expect.stringMatching(/^data:image\/png;base64,/)]);
  });

  // `readAvatarDataUrl` only swallows "the file genuinely isn't there"
  // (ENOENT/ENOTDIR) and rethrows everything else, by design — a permissions
  // problem or a corrupted home directory rejects. Without a `.catch()` at the
  // send site that rejection is an unhandled promise rejection in the main
  // process, not the silent failure this feature requires. This test would
  // fail (an unhandled rejection, and the tile never finishing its launch) if
  // that `.catch()` were removed.
  it('does not throw and still opens the tile when the face read fails for a reason other than "missing"', async () => {
    const h = harness();
    h.hermes.readHomeFileBytes = async () => {
      throw new Error('EACCES: permission denied');
    };

    await launched(h);
    await flushMicrotasks();

    expect(h.registry.openProfileIds()).toEqual(['default']);
    expect(h.windows[0]!.avatars()).toEqual([null]);
  });
});

// The old `if (tileWin) return` was a silent no-op. A directory watch fires
// again on a profile whose files are touched, and `activate` needs to raise a
// specific tile — §4.3.1.
describe('launching a profile that already has a tile', () => {
  it('shows and focuses the existing tile instead of opening a second', async () => {
    const h = harness();
    await launched(h);

    await h.registry.launch(character('default'), 'default');

    expect(h.windows).toHaveLength(1);
    expect(h.windows[0]!.shown).toBe(1);
    expect(h.windows[0]!.focused).toBe(1);
  });

  it('un-minimises it', async () => {
    const h = harness();
    await launched(h);
    h.windows[0]!.minimized = true;

    await h.registry.launch(character('default'), 'default');

    expect(h.windows[0]!.restored).toBe(1);
  });
});

describe('has and raise', () => {
  it('has() reports whether a profile currently has a tile', async () => {
    const h = harness();
    expect(h.registry.has('default')).toBe(false);

    await launched(h);

    expect(h.registry.has('default')).toBe(true);
  });

  it('raise() brings an existing tile forward and reports true', async () => {
    const h = harness();
    await launched(h);

    expect(h.registry.raise('default')).toBe(true);
    expect(h.windows[0]!.shown).toBe(1);
    expect(h.windows[0]!.focused).toBe(1);
  });

  it('raise() reports false for a profile with no tile', () => {
    const h = harness();

    expect(h.registry.raise('nobody')).toBe(false);
  });
});

describe('the ready promise', () => {
  // `tile.ready` is only ever awaited inside `restore.ts`'s "resume a prior
  // session" branch, which requires a saved session id and a client that can
  // load one. Without both, no test below would ever actually await it.
  it('resolves on a failed load, so a launch never hangs', async () => {
    const h = harness();
    withSavedSession(h.hermes, 'default', 'session-1');
    const launch = h.registry.launch(character('default'), 'default');
    h.clients[0]!.canLoadSession = true;
    h.windows[0]!.fireFailedLoad();

    await expect(launch).resolves.toBeUndefined();
  });

  it('resolves when the window is closed before it ever loads', async () => {
    const h = harness();
    withSavedSession(h.hermes, 'default', 'session-1');
    const launch = h.registry.launch(character('default'), 'default');
    h.clients[0]!.canLoadSession = true;

    // Let execution actually reach `await tileReady` before closing the
    // window — see `flushMicrotasks`. Closing it immediately would delete the
    // tile from the map before that point, and the launch would resolve via
    // the outer `isCurrent()` guard instead of via this promise at all.
    await flushMicrotasks();
    h.windows[0]!.fireClosed();

    await expect(launch).resolves.toBeUndefined();
  });
});

describe('routing updates', () => {
  it('draws an update for the session the tile is showing', async () => {
    const h = harness();
    await launched(h);

    h.clients[0]!.onUpdate('session-1', { sessionUpdate: 'agent_message_chunk' });

    expect(h.windows[0]!.updates()).toContainEqual({ sessionUpdate: 'agent_message_chunk' });
  });

  it('drops an update for a session the tile is not showing', async () => {
    const h = harness();
    await launched(h);
    const before = h.windows[0]!.updates().length;

    h.clients[0]!.onUpdate('some-other-session', { sessionUpdate: 'agent_message_chunk' });

    expect(h.windows[0]!.updates()).toHaveLength(before);
  });

  it('sends an update only to the tile that owns the client', async () => {
    const h = harness();
    await launched(h, 'default');
    await launched(h, 'ford');

    h.clients[1]!.onUpdate('session-1', { sessionUpdate: 'agent_message_chunk' });

    expect(h.windows[0]!.updates()).not.toContainEqual({
      sessionUpdate: 'agent_message_chunk',
    });
    expect(h.windows[1]!.updates()).toContainEqual({ sessionUpdate: 'agent_message_chunk' });
  });

  it('tells the tile when its agent exits', async () => {
    const h = harness();
    await launched(h);

    h.clients[0]!.onExit(1);

    expect(h.windows[0]!.updates()).toContainEqual({ sessionUpdate: 'circe/exited', code: 1 });
  });
});

describe('prompting', () => {
  it('sends to the tile’s own session and ends the turn when it resolves', async () => {
    const h = harness();
    await launched(h);

    const turn = h.registry.prompt('default', 'hello');
    expect(h.clients[0]!.prompts).toEqual([{ sessionId: 'session-1', text: 'hello' }]);

    h.clients[0]!.finishTurn();
    await turn;

    expect(h.windows[0]!.updates()).toContainEqual({ sessionUpdate: 'circe/turn-end' });
  });

  // Both outcomes end the turn: a failed prompt must not leave the previous
  // bubble streaming forever.
  it('ends the turn and says so when the prompt fails', async () => {
    const h = harness();
    await launched(h);
    h.clients[0]!.prompt = () => Promise.reject(new Error('connection closed'));

    await h.registry.prompt('default', 'hello');

    expect(h.windows[0]!.updates()).toContainEqual({ sessionUpdate: 'circe/turn-end' });
    expect(h.windows[0]!.openings().some((t) => t.includes('connection closed'))).toBe(true);
  });

  // There is no window to say anything into, so silence is the only option
  // here. Every branch that *does* have a tile ends in something visible.
  it('does nothing for a profile with no tile', async () => {
    const h = harness();
    await launched(h); // a real tile exists, to prove the "no tile" case doesn't touch it
    const sentBefore = h.windows[0]!.sent.length;

    await expect(h.registry.prompt('nobody', 'hello')).resolves.toBeUndefined();

    expect(h.windows[0]!.sent).toHaveLength(sentBefore);
    expect(h.clients[0]!.prompts).toEqual([]);
  });

  // The launch window: from tile creation to a live session, `route()` holds
  // rather than drops. Nothing should be drawn while a message sits there.
  it('holds a message typed during launch without emitting anything yet', () => {
    const h = harness();
    h.armNext({ holdStart: true });
    h.registry.launch(character('default'), 'default');
    const win = h.windows[0]!;

    void h.registry.prompt('default', 'are you there?');

    expect(win.sent).toEqual([]);
  });
});

describe('closing a tile', () => {
  it('stops the client and forgets the tile', async () => {
    const h = harness();
    await launched(h);

    h.registry.close('default');

    expect(h.clients[0]!.stopped).toBeGreaterThan(0);
    expect(h.registry.openProfileIds()).toEqual([]);
  });

  it('stops the client when the window is closed natively', async () => {
    const h = harness();
    await launched(h);

    h.windows[0]!.fireClosed();

    expect(h.clients[0]!.stopped).toBeGreaterThan(0);
    expect(h.registry.openProfileIds()).toEqual([]);
  });

  it('leaves another profile’s tile alone', async () => {
    const h = harness();
    await launched(h, 'default');
    await launched(h, 'ford');

    h.registry.close('ford');

    expect(h.registry.openProfileIds()).toEqual(['default']);
    expect(h.clients[0]!.stopped).toBe(0);
  });
});

// I3: the cascade index used to be `this.tiles.size`, which drops when a
// tile closes and can then repeat — landing a new tile on the exact
// coordinates of one still open. A monotonic counter fixes it; these tests
// are written to go red against `this.tiles.size` (see the report for the
// mutation proof).
describe('cascade index', () => {
  it('never repeats the index of a tile that is still open, even after one closes', async () => {
    const h = harness();
    await launched(h, 'a');
    await launched(h, 'b');
    await launched(h, 'c');
    await launched(h, 'd');
    expect(h.indices).toEqual([0, 1, 2, 3]);

    h.registry.close('b'); // frees up nothing an index-by-size scheme wouldn't reuse

    await launched(h, 'e');

    const liveIndices = [h.indices[0], h.indices[2], h.indices[3]]; // a, c, d
    expect(liveIndices).not.toContain(h.indices[4]);
  });

  it('keeps handing out increasing indices across many opens and closes', async () => {
    const h = harness();
    for (const id of ['a', 'b', 'c']) await launched(h, id);
    h.registry.close('a');
    h.registry.close('b');
    await launched(h, 'd');
    await launched(h, 'e');

    expect(h.indices).toEqual([0, 1, 2, 3, 4]);
  });
});

describe('supersession', () => {
  // The guard Phase 1 established, per profile. A launch that has been
  // replaced must not act on shared state after its replacement is live.
  //
  // Closing the tile is what makes a genuine second launch for the same
  // profile possible at all (`launch` raises rather than duplicates while an
  // entry exists), so launch A's window is closed to free the profile up —
  // but its own `start()` is held open, so launch A is still mid-flight,
  // captured over its own now-stale `isCurrent`, when launch B registers and
  // finishes. Releasing A's start afterwards lets its `restoreOrCreateSession`
  // actually run its course; unguarded, it would call its own `newSession()`
  // and overwrite `circe/state.json` out from under the tile the user is
  // actually looking at.
  it('a superseded launch does not open a session or overwrite the live tile’s state', async () => {
    const h = harness();
    h.armNext({ holdStart: true });
    const first = h.registry.launch(character('default'), 'default');
    const clientA = h.clients[0]!;

    h.windows[0]!.fireClosed(); // frees the profile up for a real second launch
    await launched(h, 'default'); // launch B takes over the profile and finishes

    clientA.releaseStart();
    await first;

    expect(clientA.newSessionCalls).toBe(0);
    expect(h.registry.openProfileIds()).toEqual(['default']);
  });

  // Isolates `isCurrent()`'s own contribution from `emit()`'s `isDestroyed()`
  // fallback: the stale window is made to keep reporting itself as not
  // destroyed (`lagDestroy`), the real-world gap between a window's `closed`
  // event and `isDestroyed()` catching up. If `isCurrent()` weren't checked
  // first, the fallback alone would let this update through.
  it('a stale exit handler draws nothing once superseded, even if the old window has not reported itself destroyed yet', async () => {
    const h = harness();
    await launched(h);
    const staleClient = h.clients[0]!;
    const staleWin = h.windows[0]!;
    staleWin.lagDestroy = true;
    staleWin.fireClosed();
    await launched(h, 'default');
    const newWin = h.windows[1]!;

    staleClient.onExit(1);

    expect(staleWin.updates()).not.toContainEqual({ sessionUpdate: 'circe/exited', code: 1 });
    expect(newWin.updates()).not.toContainEqual({ sessionUpdate: 'circe/exited', code: 1 });
  });
});

describe('a launch that cannot reach its agent', () => {
  it('reaps the client and explains itself in the tile', async () => {
    const h = harness(new Error('spawn ENOENT'));
    const launch = h.registry.launch(character('default'), 'default');
    h.windows[0]!.fireLoaded();
    await launch;

    expect(h.clients[0]!.stopped).toBeGreaterThan(0);
    const text = h.windows[0]!.openings().join('\n');
    expect(text).toContain('spawn ENOENT');
    expect(text).toMatch(/hermes setup/);
  });

  it('reports a message typed while it was starting as unsent', async () => {
    const h = harness(new Error('spawn ENOENT'));
    const launch = h.registry.launch(character('default'), 'default');
    void h.registry.prompt('default', 'are you there?'); // held: launch in flight
    h.windows[0]!.fireLoaded();
    await launch;

    const text = h.windows[0]!.openings().join('\n');
    expect(text).toMatch(/message you typed while it was starting wasn't sent/i);
  });

  // The window is still on screen with an enabled input, so the tile stays
  // registered — orphaning it would make it unreachable by `prompt`, `close`,
  // `raise` and `profileForSender` alike, and a relaunch would then miss it
  // and stack a second window on top. A message typed afterward must land on
  // the "no session" branch, not silence.
  it('keeps the tile registered, so a message typed afterward gets a real answer', async () => {
    const h = harness(new Error('spawn ENOENT'));
    const launch = h.registry.launch(character('default'), 'default');
    h.windows[0]!.fireLoaded();
    await launch;

    expect(h.registry.openProfileIds()).toEqual(['default']);

    await h.registry.prompt('default', 'are you still there?');

    expect(h.windows[0]!.updates()).toContainEqual({ sessionUpdate: 'circe/turn-end' });
    expect(
      h.windows[0]!.openings().some((t) => t.includes('no agent session right now')),
    ).toBe(true);
  });

  // Registered, but with no live session: a relaunch must raise the same
  // window rather than stack a second one on top of it.
  it('raises the same tile on relaunch instead of opening a second one', async () => {
    const h = harness(new Error('spawn ENOENT'));
    const launch = h.registry.launch(character('default'), 'default');
    h.windows[0]!.fireLoaded();
    await launch;

    await h.registry.launch(character('default'), 'default');

    expect(h.windows).toHaveLength(1);
    expect(h.windows[0]!.shown).toBe(1);
    expect(h.windows[0]!.focused).toBe(1);
  });
});

describe('routing an IPC message to the tile that sent it', () => {
  it('names the profile a window belongs to', async () => {
    const h = harness();
    await launched(h, 'default');
    await launched(h, 'ford');

    expect(h.registry.profileForSender(h.windows[1]!.sender)).toBe('ford');
  });

  // A window may only ever speak for itself — §4.3.1.
  it('answers null for a sender it does not recognise', async () => {
    const h = harness();
    await launched(h);

    expect(h.registry.profileForSender({})).toBeNull();
  });
});

// D1 (2026-08-18 walkthrough): `SOUL.md` and `circe.json` do not arrive
// together. A tile launched on the first one shows `DEFAULT_PALETTE`, and
// nothing re-read the second — so every specialist the orchestrator created
// wore the wrong colours for its whole first session.
describe('re-theming an open tile', () => {
  const RECOLOURED = { bg: '#123524', border: '#a7f3d0', accent: '#34d399' };

  it('sends the new character when the palette has changed', async () => {
    const h = harness();
    await launched(h);

    h.registry.retheme('default', { ...character('default'), palette: RECOLOURED });

    expect(h.windows[0]!.characters()).toEqual([{ ...character('default'), palette: RECOLOURED }]);
  });

  it('sends the new character when the name has changed', async () => {
    const h = harness();
    await launched(h);

    h.registry.retheme('default', { ...character('default'), name: 'Master Patterner' });

    expect(h.windows[0]!.characters().map((c) => c.name)).toEqual(['Master Patterner']);
  });

  // The sweep runs on every write under `profiles/`, and an agent in
  // conversation writes memory and session state constantly. Re-sending an
  // identical character on each of those would repaint the tile for nothing.
  it('sends nothing when the character is unchanged', async () => {
    const h = harness();
    await launched(h);

    h.registry.retheme('default', character('default'));

    expect(h.windows[0]!.characters()).toEqual([]);
  });

  it('sends nothing on a second identical call after a real change', async () => {
    const h = harness();
    await launched(h);
    const recoloured = { ...character('default'), palette: RECOLOURED };

    h.registry.retheme('default', recoloured);
    h.registry.retheme('default', recoloured);

    expect(h.windows[0]!.characters()).toHaveLength(1);
  });

  it('does nothing for a profile that has no tile', async () => {
    const h = harness();
    await launched(h);

    h.registry.retheme('ford', { ...character('ford'), palette: RECOLOURED });

    expect(h.windows[0]!.characters()).toEqual([]);
  });
});

describe('permission requests', () => {
  const request = { id: 7, description: 'Delete build output', command: 'rm -rf build' };

  it('retries a missed approval in its conversation and requires a fresh decision', async () => {
    const h = harness();
    await launched(h);
    const client = h.clients[0]!;
    const turn = h.registry.prompt('default', 'Clean up');
    const answer = client.onPermission({ ...request, sessionId: 'session-1' });
    client.finishTurn();
    await turn;
    await expect(answer).resolves.toBe('deny');
    expect(h.windows[0]!.updates()).toContainEqual({
      sessionUpdate: 'circe/permission-resolved', id: 7, outcome: 'deny', canRetry: true,
    });

    const retry = h.registry.retryPermission('default', 7);
    expect(client.prompts.at(-1)).toEqual({
      sessionId: 'session-1',
      text: 'I missed the approval dialog. Please retry the following action and ask for approval again if needed:\n\nrm -rf build',
    });
    await h.registry.retryPermission('default', 7);
    expect(client.prompts).toHaveLength(2);
    const fresh = client.onPermission({ ...request, id: 8, sessionId: 'session-1' });
    const resolved = vi.fn();
    void fresh.then(resolved);
    await flushMicrotasks();
    expect(resolved).not.toHaveBeenCalled();
    h.registry.answerPermission('default', 8, 'allow_once');
    await expect(fresh).resolves.toBe('allow_once');
    client.finishTurn();
    await retry;
  });

  it('ignores retries for pending, allowed, unknown, or another tile’s approvals', async () => {
    const h = harness();
    await launched(h);
    const answer = h.clients[0]!.onPermission(request);
    await h.registry.retryPermission('default', 7);
    await h.registry.retryPermission('default', 999);
    await h.registry.retryPermission('ford', 7);
    h.registry.answerPermission('default', 7, 'allow_once');
    await answer;
    await h.registry.retryPermission('default', 7);
    expect(h.clients[0]!.prompts).toHaveLength(0);
  });

  it('does not retry old actions after a new message or a disconnected agent', async () => {
    const h = harness();
    await launched(h);
    const client = h.clients[0]!;
    const answer = client.onPermission(request);
    h.registry.answerPermission('default', 7, 'deny');
    await answer;
    const turn = h.registry.prompt('default', 'Do something else');
    await h.registry.retryPermission('default', 7);
    expect(client.prompts).toHaveLength(1);
    const next = client.onPermission({ ...request, id: 8 });
    client.onExit(1);
    await next;
    await h.registry.retryPermission('default', 8);
    expect(client.prompts).toHaveLength(1);
    client.finishTurn();
    await turn;
  });

  it('keeps retries in the original conversation when the user switches tabs', async () => {
    const h = harness();
    await launched(h);
    const client = h.clients[0]!;
    client.canLoadSession = true;
    const answer = client.onPermission({ ...request, sessionId: 'session-1' });
    h.registry.answerPermission('default', 7, 'deny');
    await answer;
    await h.registry.newTab('default');
    await h.registry.retryPermission('default', 7);
    expect(client.prompts).toHaveLength(0);
    await h.registry.switchTab('default', 0);
    const retry = h.registry.retryPermission('default', 7);
    expect(client.prompts.at(-1)?.sessionId).toBe('session-1');
    client.finishTurn();
    await retry;
  });

  it('auto-approves this task, including waiting requests, and resets for the next task', async () => {
    const h = harness();
    await launched(h);
    const client = h.clients[0]!;
    const turn = h.registry.prompt('default', 'Do several things');
    const scoped = { ...request, sessionId: 'session-1', canAllowTask: true };
    const first = client.onPermission(scoped);
    const waiting = client.onPermission({ ...scoped, id: 8 });
    h.registry.answerPermission('default', 7, 'allow_task');
    await expect(first).resolves.toBe('allow_task');
    await expect(waiting).resolves.toBe('allow_task');
    await expect(client.onPermission({ ...scoped, id: 9, command: 'different command' })).resolves.toBe('allow_task');
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ yolo: true });
    client.finishTurn();
    await turn;
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ yolo: false });
    const next = h.registry.prompt('default', 'A new task');
    const nextAnswer = client.onPermission({ ...scoped, id: 10 });
    const resolved = vi.fn();
    void nextAnswer.then(resolved);
    await Promise.resolve();
    expect(resolved).not.toHaveBeenCalled();
    h.registry.answerPermission('default', 10, 'deny');
    await expect(nextAnswer).resolves.toBe('deny');
    client.finishTurn();
    await next;
  });

  it('does not grant task consent without a running task and a one-time option', async () => {
    const h = harness();
    await launched(h);
    const idle = h.clients[0]!.onPermission({ ...request, sessionId: 'session-1', canAllowTask: true });
    h.registry.answerPermission('default', 7, 'allow_task');
    await expect(idle).resolves.toBe('deny');
    const turn = h.registry.prompt('default', 'Work');
    const unsupported = h.clients[0]!.onPermission({ ...request, sessionId: 'session-1' });
    h.registry.answerPermission('default', 7, 'allow_task');
    await expect(unsupported).resolves.toBe('deny');
    h.clients[0]!.finishTurn();
    await turn;
  });

  it('keeps YOLO scoped to one conversation and revokes it on interruption and exit', async () => {
    const h = harness();
    await launched(h);
    const client = h.clients[0]!;
    client.canLoadSession = true;
    const turn = h.registry.prompt('default', 'Work');
    const scoped = { ...request, sessionId: 'session-1', canAllowTask: true };
    const first = client.onPermission(scoped);
    h.registry.answerPermission('default', 7, 'allow_task');
    await first;
    await h.registry.newTab('default');
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ yolo: false });
    const otherTurn = h.registry.prompt('default', 'Other work');
    const other = client.onPermission({ ...scoped, sessionId: 'session-2', id: 8 });
    const resolved = vi.fn();
    void other.then(resolved);
    await Promise.resolve();
    expect(resolved).not.toHaveBeenCalled();
    h.registry.answerPermission('default', 8, 'deny');
    await other;
    await h.registry.switchTab('default', 0);
    const followup = h.registry.prompt('default', 'Change direction');
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ yolo: false });
    const revised = client.onPermission({ ...scoped, id: 9 });
    h.registry.answerPermission('default', 9, 'allow_task');
    await revised;
    // The older prompt finishing must not revoke consent for its replacement.
    client.finishTurn('session-1');
    await turn;
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ yolo: true });
    client.onExit(1);
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ yolo: false });
    client.finishTurn('session-1');
    client.finishTurn('session-2');
    await Promise.all([followup, otherTurn]);
  });

  it('revokes task approval when a prompt fails', async () => {
    const h = harness();
    await launched(h);
    const client = h.clients[0]!;
    let reject!: (error: Error) => void;
    vi.spyOn(client, 'prompt').mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const turn = h.registry.prompt('default', 'Work');
    const answer = client.onPermission({ ...request, sessionId: 'session-1', canAllowTask: true });
    h.registry.answerPermission('default', 7, 'allow_task');
    await answer;
    reject(new Error('Connection failed'));
    await turn;
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ yolo: false });
  });

  it('rejects a permission callback from a closed client after relaunch', async () => {
    const h = harness();
    await launched(h);
    const old = h.clients[0]!;
    h.registry.close('default');
    await launched(h);
    await expect(old.onPermission(request)).resolves.toBe('deny');
  });

  it('draws a request and waits for the matching answer', async () => {
    const h = harness();
    await launched(h);

    const answer = h.clients[0]!.onPermission(request);
    expect(h.windows[0]!.updates()).toContainEqual({
      sessionUpdate: 'circe/permission',
      ...request,
    });

    h.registry.answerPermission('default', 7, 'allow_once');
    await expect(answer).resolves.toBe('allow_once');
    expect(h.windows[0]!.updates()).toContainEqual({
      sessionUpdate: 'circe/permission-resolved',
      id: 7,
      outcome: 'allow_once',
    });
  });

  it('denies a pending request immediately when its window closes', async () => {
    const h = harness();
    await launched(h);

    const answer = h.clients[0]!.onPermission(request);
    h.windows[0]!.fireClosed();

    await expect(answer).resolves.toBe('deny');
  });

  it('keeps an approval pending until the user returns and decides', async () => {
    vi.useFakeTimers();
    const h = harness();
    await launched(h);

    const answer = h.clients[0]!.onPermission(request);
    const resolved = vi.fn();
    void answer.then(resolved);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(resolved).not.toHaveBeenCalled();
    expect(h.windows[0]!.updates().some((u) => u.sessionUpdate === 'circe/permission-resolved')).toBe(false);

    h.registry.answerPermission('default', 7, 'allow_once');
    await expect(answer).resolves.toBe('allow_once');
    expect(h.windows[0]!.updates()).toContainEqual({
      sessionUpdate: 'circe/permission-resolved',
      id: 7,
      outcome: 'allow_once',
    });
  });

  it('denies pending approvals when the agent connection exits', async () => {
    const h = harness();
    await launched(h);
    const answer = h.clients[0]!.onPermission(request);
    h.clients[0]!.onExit(1);
    await expect(answer).resolves.toBe('deny');
  });

  it('clears approvals for a finished turn without dismissing another conversation’s request', async () => {
    const h = harness();
    await launched(h);
    h.clients[0]!.canLoadSession = true;
    const turn = h.registry.prompt('default', 'Wait for approval');
    await h.registry.newTab('default');
    const first = h.clients[0]!.onPermission({ ...request, sessionId: 'session-1' });
    const second = h.clients[0]!.onPermission({ ...request, id: 8, sessionId: 'session-2' });
    const secondResolved = vi.fn();
    void second.then(secondResolved);
    h.clients[0]!.finishTurn('session-1');
    await turn;
    await expect(first).resolves.toBe('deny');
    expect(secondResolved).not.toHaveBeenCalled();
    h.registry.answerPermission('default', 8, 'allow_once');
    await expect(second).resolves.toBe('allow_once');
  });

  it('ignores answers from another tile or for a stale id', async () => {
    const h = harness();
    await launched(h);
    const answer = h.clients[0]!.onPermission(request);

    h.registry.answerPermission('ford', 7, 'allow_once');
    h.registry.answerPermission('default', 999, 'allow_once');
    h.registry.answerPermission('default', 7, 'deny');

    await expect(answer).resolves.toBe('deny');
  });

  it('dismisses an interrupted action’s approval when a follow-up arrives', async () => {
    const h = harness();
    await launched(h);
    const first = h.registry.prompt('default', 'Do the work');
    const approval = h.clients[0]!.onPermission({ ...request, sessionId: 'session-1' });
    const followup = h.registry.prompt('default', 'Stop and change direction');
    await expect(approval).resolves.toBe('deny');
    h.clients[0]!.finishTurn('session-1');
    h.clients[0]!.finishTurn('session-1');
    await Promise.all([first, followup]);
  });
});

describe('personal memory in tile conversations', () => {
  const prepared = (sessionId = 'session-1'): PreparedContext => ({
    text: 'A checkpoint with evidence.', generation: 0, userSourceId: 'source-user',
    receipt: { profileId: 'default', sessionId, id: '11111111-1111-4111-8111-111111111111', createdAt: 'now', facts: [], checkpoint: null, sources: [], outcome: 'prepared' },
  });

  it('captures original user and assistant text separately and emits the actual supplied receipt', async () => {
    const memory: TileMemory = { recall: vi.fn(async () => ''), capture: vi.fn(), prepare: vi.fn(async () => prepared()), startTurn: vi.fn(async () => {}), completeTurn: vi.fn() };
    const h = harness(null, memory); await launched(h);
    const turn = h.registry.prompt('default', 'Plan a garden.'); await flushMicrotasks();
    h.clients[0]!.onUpdate('session-1', { sessionUpdate: 'agent_message_chunk', content: { text: 'I propose basil.' } });
    h.clients[0]!.finishTurn(); await turn;
    expect(memory.completeTurn).toHaveBeenCalledWith('Plan a garden.', 'I propose basil.', prepared());
    expect(memory.capture).not.toHaveBeenCalled();
    expect(h.windows[0]!.updates().find((u) => u.sessionUpdate === 'circe/context-used')?.receipt).toEqual(prepared().receipt);
  });

  it('does not misattribute interrupted assistant output to a follow-up', async () => {
    const memory: TileMemory = { recall: vi.fn(async () => ''), capture: vi.fn(), prepare: vi.fn(async () => prepared()), completeTurn: vi.fn(), failedTurn: vi.fn(async () => {}) };
    const h = harness(null, memory); await launched(h);
    const first = h.registry.prompt('default', 'Plan a garden.'); await flushMicrotasks();
    h.clients[0]!.onUpdate('session-1', { sessionUpdate: 'agent_message_chunk', content: { text: 'Old partial output.' } });
    const second = h.registry.prompt('default', 'Change the budget.'); await flushMicrotasks();
    h.clients[0]!.onUpdate('session-1', { sessionUpdate: 'agent_message_chunk', content: { text: 'New answer.' } });
    h.clients[0]!.finishTurn(); h.clients[0]!.finishTurn(); await Promise.all([first, second]);
    expect(memory.completeTurn).toHaveBeenCalledTimes(1);
    expect(memory.completeTurn).toHaveBeenCalledWith('Change the budget.', 'New answer.', prepared());
    expect(memory.failedTurn).toHaveBeenCalledTimes(1);
  });

  it('restores an archived context receipt when Hermes replays the framed user message', async () => {
    const memory: TileMemory = { recall: vi.fn(async () => ''), capture: vi.fn(), receipt: vi.fn(() => prepared().receipt) };
    const h = harness(null, memory); await launched(h);
    const prompt = withPersonalContext('My question', `Circe context receipt: ${prepared().receipt.id}\nSaved facts`);
    h.clients[0]!.onUpdate('session-1', { sessionUpdate: 'user_message_chunk', content: { text: prompt } });
    expect(memory.receipt).toHaveBeenCalledWith('default', prepared().receipt.id);
    expect(h.windows[0]!.updates().at(-1)?.receipt).toEqual(prepared().receipt);
  });

  it('keeps attachment paths out of automatic capture and the recall query', async () => {
    const memory: TileMemory = { recall: vi.fn(async () => ''), capture: vi.fn() };
    const h = harness(null, memory); await launched(h);
    const turn = h.registry.prompt('default', {
      text: 'I prefer tea.', images: [],
      files: [{ type: 'file', name: 'private.txt', path: '/tmp/private.txt' }],
    });
    await flushMicrotasks();
    expect(h.clients[0]!.prompts[0]!.text).toContain('/tmp/private.txt');
    expect(memory.recall).toHaveBeenCalledWith('I prefer tea.');
    h.clients[0]!.finishTurn(); await turn;
    expect(memory.capture).toHaveBeenCalledWith('I prefer tea.', { profileId: 'default', sessionId: 'session-1' });
  });

  it('retrieves context but captures only original user text after completion', async () => {
    const memory: TileMemory = { recall: vi.fn(async () => 'A saved preference.'), capture: vi.fn() };
    const h = harness(null, memory); await launched(h);
    const turn = h.registry.prompt('default', 'I prefer tea.');
    await flushMicrotasks();
    const prompt = h.clients[0]!.prompts[0]!.text;
    expect(prompt).toContain('A saved preference.');
    expect(originalUserMessage(prompt)).toBe('I prefer tea.');
    expect(memory.capture).not.toHaveBeenCalled();
    h.clients[0]!.finishTurn(); await turn;
    expect(memory.capture).toHaveBeenCalledWith('I prefer tea.', { profileId: 'default', sessionId: 'session-1' });
  });

  it('delivers follow-ups while the first turn is running and keeps preparation in order', async () => {
    let release!: (context: string) => void;
    const memory: TileMemory = {
      recall: vi.fn().mockImplementationOnce(() => new Promise<string>((r) => { release = r; }))
        .mockResolvedValueOnce('Second recall'), capture: vi.fn(),
    };
    const h = harness(null, memory); await launched(h);
    const first = h.registry.prompt('default', 'First request');
    const second = h.registry.prompt('default', 'Second request');
    await flushMicrotasks(); expect(h.clients[0]!.prompts).toHaveLength(0);
    release('First recall'); await flushMicrotasks();
    expect(h.clients[0]!.prompts.map((p) => originalUserMessage(p.text))).toEqual(['First request', 'Second request']);
    h.clients[0]!.finishTurn(); h.clients[0]!.finishTurn(); await Promise.all([first, second]);
  });

  it('sends normally when recall is unavailable and does not send after a tile closes', async () => {
    const memory: TileMemory = { recall: vi.fn(async () => { throw new Error('Offline'); }), capture: vi.fn() };
    const h = harness(null, memory); await launched(h);
    const turn = h.registry.prompt('default', 'Hello'); await flushMicrotasks();
    expect(h.clients[0]!.prompts[0]!.text).toBe('Hello');
    h.clients[0]!.finishTurn(); await turn;
    let release!: (context: string) => void;
    memory.recall = vi.fn(() => new Promise<string>((r) => { release = r; }));
    const closing = h.registry.prompt('default', 'Another message'); await flushMicrotasks();
    h.registry.close('default'); release('Saved fact'); await closing;
    expect(h.clients[0]!.prompts).toHaveLength(1);
    expect(memory.capture).toHaveBeenCalledTimes(1);
  });
});


describe('window model selection', () => {
  function enableModels(client: FakeClient) {
    const models = {
      currentModelId: 'first:a',
      availableModels: [{ id: 'first:a', name: 'A', provider: 'first' }, { id: 'second:b', name: 'B', provider: 'second' }],
    };
    const capabilities = client as TileClient;
    capabilities.modelsForSession = () => models;
    const change = vi.fn(async (_sessionId: string, id: string) => { models.currentModelId = id; });
    capabilities.setSessionModel = change;
    return change;
  }

  it('routes model selection to one window and rejects unlisted choices', async () => {
    const h = harness();
    await launched(h, 'default');
    await launched(h, 'other');
    const first = enableModels(h.clients[0]!);
    const second = enableModels(h.clients[1]!);
    await h.registry.changeModel('default', 'unknown');
    expect(first).not.toHaveBeenCalled();
    await h.registry.changeModel('default', 'second:b');
    expect(first).toHaveBeenCalledWith('session-1', 'second:b');
    expect(second).not.toHaveBeenCalled();
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ busy: false, canChangeModel: true, models: { currentModelId: 'second:b' } });
  });

  it('waits for a switch before sending a prompt and prevents concurrent switches', async () => {
    const h = harness();
    await launched(h);
    const change = enableModels(h.clients[0]!);
    let finish!: () => void;
    change.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const switching = h.registry.changeModel('default', 'second:b');
    const prompt = h.registry.prompt('default', 'Hello');
    expect(h.clients[0]!.prompts).toHaveLength(0);
    await h.registry.changeModel('default', 'second:b');
    expect(change).toHaveBeenCalledTimes(1);
    finish();
    await switching;
    await flushMicrotasks();
    expect(h.clients[0]!.prompts).toHaveLength(1);
    await h.registry.changeModel('default', 'second:b');
    expect(change).toHaveBeenCalledTimes(1);
    h.clients[0]!.finishTurn();
    await prompt;
  });

  it('shows a failed switch and restores the controls', async () => {
    const h = harness();
    await launched(h);
    enableModels(h.clients[0]!).mockRejectedValue(new Error('Unavailable provider'));
    await h.registry.changeModel('default', 'second:b');
    expect(h.windows[0]!.openings().join('')).toContain('Unavailable provider');
    expect(h.windows[0]!.tabs().at(-1)).toMatchObject({ busy: false, canChangeModel: true, models: { currentModelId: 'first:a' } });
  });
});
