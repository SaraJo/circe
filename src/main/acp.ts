import { parseSessionModels, type SessionModels } from '../shared/models';
import type { ImageAttachment } from '../shared/prompt';
import { spawn, type ChildProcess } from 'node:child_process';
import { homedir } from 'node:os';
import { hermesPaths } from './hermes/runtime';
import type { ContextMcpServer } from './memory/contextServer';
import { harnessLabel, withAgentInstructions, type HarnessId } from '../shared/harness';
import type { HarnessLaunch } from './harness';

export interface AcpUpdate {
  /**
   * The *inner* `update` object of an ACP `session/update` notification —
   * `{ sessionUpdate, ... }` — passed through to the renderer as-is.
   */
  [key: string]: unknown;
}

export type PermissionChoice = 'allow_once' | 'allow_session' | 'allow_task' | 'deny';

export interface PermissionRequest {
  sessionId?: string;
  canAllowTask?: boolean;
  id: number;
  description: string;
  command: string;
}

interface PermissionOption {
  optionId?: string;
  kind?: string;
  name?: string;
}

export function isPermissionChoice(value: unknown): value is PermissionChoice {
  return value === 'allow_once' || value === 'allow_session' || value === 'allow_task' || value === 'deny';
}

/** Maps only Circe's non-persistent answers to options Hermes offered. */
export function optionIdFor(
  choice: PermissionChoice,
  options: PermissionOption[] = [],
): string | null {
  const ids = new Set(options.map((option) => option.optionId).filter(Boolean));
  const order: Record<PermissionChoice, string[]> = {
    allow_task: ['allow_once'], // Task consent must never grant session-wide permission.
    allow_once: ['allow_once', 'allow_session'],
    allow_session: ['allow_session', 'allow_once'],
    deny: ['deny'],
  };
  return order[choice].find((id) => ids.has(id)) ?? null;
}

export interface AcpOptions {
  profileId: string;
  resolveLaunch?(): Promise<HarnessLaunch>;
  mcpServers?: ContextMcpServer[];
  cwd?: string;
  /**
   * `sessionId` is the *outer* `params.sessionId` of the notification; `update`
   * is the inner object carrying `sessionUpdate`. One client serves several
   * sessions, so the id is the only thing that says which tab an update belongs
   * to — forwarding the update alone would land a replayed history in whatever
   * tab happened to be active.
   */
  onUpdate(sessionId: string, update: AcpUpdate): void;
  onExit(code: number | null): void;
  /** Missing handlers deny by default; task auto-approval requires explicit user consent in the handler. */
  onPermission?(request: PermissionRequest): Promise<PermissionChoice>;
}

/** Splits a newline-delimited JSON stream, returning whatever is left over. */
export function parseFrames(buffer: string): { frames: unknown[]; rest: string } {
  const lines = buffer.split('\n');
  const rest = lines.pop() ?? '';
  const frames: unknown[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      frames.push(JSON.parse(trimmed));
    } catch {
      // Hermes writes human-readable startup lines before the protocol begins.
    }
  }
  return { frames, rest };
}

/** initialize / session/new should answer quickly; a stall there is unambiguous. */
const HANDSHAKE_TIMEOUT_MS = 30_000;

/** Uses the model selected for this session, never the first available model. */
export function sessionModelName(response: unknown): string | null {
  if (!response || typeof response !== 'object') return null;
  const models = (response as { models?: unknown }).models;
  if (!models || typeof models !== 'object') return null;
  const { currentModelId, availableModels } = models as {
    currentModelId?: unknown; availableModels?: unknown;
  };
  if (typeof currentModelId !== 'string' || !currentModelId.trim()) return null;
  if (Array.isArray(availableModels)) {
    const selected = availableModels.find((entry) =>
      entry && typeof entry === 'object' && entry.modelId === currentModelId);
    if (typeof selected?.name === 'string' && selected.name.trim()) return selected.name.trim();
  }
  return currentModelId.trim();
}

export class AcpClient {
  harness: HarnessId = 'hermes';
  private launch: HarnessLaunch | null = null;
  private lifecycle = 0;
  private readonly needsInstructions = new Set<string>();
  private contextToolsRejected = false;
  private readonly promptRuns = new Map<string, {
    blocks: Array<Record<string, string>>;
    interrupting: boolean;
    permissionEpoch: object;
    completion: Promise<void>;
  }>();
  private child: ChildProcess | null = null;
  private buffer = '';
  private readonly sessionModels = new Map<string, string | null>();
  private readonly modelChoices = new Map<string, SessionModels>();
  private nextId = 1;
  private pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private loadSessionSupported = false;
  private imagePromptSupported = false;
  private listSessionsSupported = false;
  private startPromise: Promise<void> | null = null;

  constructor(private opts: AcpOptions) {}

  /**
   * The working directory this client presents to Hermes. Resolved in exactly
   * one place because it is not decoration: `session/load` has to present the
   * same `cwd` the session was created with, and separate literals in `spawn`,
   * `session/new` and `session/load` are three chances for them to drift apart.
   */
  private get cwd(): string {
    return this.launch?.cwd ?? this.opts.cwd ?? homedir();
  }

  /**
   * Every request needs a live child to answer it. Without this, a request
   * against a dead or never-started client is *silently accepted*: `send` is
   * optional-chained and a destroyed `stdin.write()` returns false rather than
   * throwing, so the frame goes nowhere and the promise never settles.
   * `session/prompt` deliberately carries no timeout (a real turn can run for
   * minutes), so "never settles" means the tile thinks forever with no
   * `circe/turn-end` — a hang, not an error. Failing loudly here is what turns
   * that into something the user can be told about.
   */
  private assertRunning(): void {
    if (!this.child) throw new Error('ACP client is not running');
  }

  /**
   * Spawns `hermes -p <profile> acp` and completes the ACP handshake. Idempotent:
   * a second call while starting (or already started) returns the same promise
   * rather than spawning a second child that would share this instance's request-id
   * space and get its `exit` handler reject the live session's pending requests
   * (ported from acpClient.js:115's `if (this._child) return this._ready;` guard).
   *
   * A failed start stays cached as a rejection: repeated calls keep returning the
   * same rejected promise until `stop()` is called. This is deliberate, not
   * inherited — it matches the prototype's shape, and an explicit stop()-then-
   * start() to retry is more predictable than a silent auto-respawn on every call
   * to a client that's failing to start.
   */
  start(): Promise<void> {
    if (!this.startPromise) this.startPromise = this.doStart();
    return this.startPromise;
  }

  private async doStart(): Promise<void> {
    const lifecycle = this.lifecycle;
    const { bin, home } = hermesPaths();
    const launch = this.opts.resolveLaunch ? await this.opts.resolveLaunch() : {
      id: 'hermes' as const, bin, args: ['-p', this.opts.profileId, 'acp', '--accept-hooks'],
      env: { ...process.env, HERMES_HOME: home, HERMES_ACCEPT_HOOKS: '1' },
    };
    if (lifecycle !== this.lifecycle) throw new Error('ACP launch was cancelled');
    this.launch = launch;
    this.harness = launch.id;
    // Captured locally so the `exit` closure below can tell whether it belongs
    // to the child that's still current by the time it fires. `kill()` is
    // asynchronous, so a superseded child's `exit` can arrive after a restart
    // has already assigned `this.child` to a new process — without this check
    // it would reject the new child's in-flight requests and report a false
    // `onExit` for a session that's actually running fine.
    const child = spawn(launch.bin, launch.args, {
      cwd: this.cwd,
      env: launch.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;

    // A process can close its input before its exit event reaches us. Handle
    // EPIPE (and spawn failures) so they cannot crash the desktop application.
    const connectionFailed = (error: Error) => {
      if (this.child !== child) return;
      this.child = null;
      this.promptRuns.clear();
      for (const pending of this.pending.values()) {
        pending.reject(new Error(`${this.harness} acp connection failed (${error.message})`));
      }
      this.pending.clear();
      child.kill();
      this.opts.onExit(null);
    };
    child.on('error', connectionFailed);
    child.stdin!.on('error', connectionFailed);
    child.stdout!.on('data', (b: Buffer) => this.onData(b.toString()));
    child.stderr!.on('data', (b: Buffer) =>
      process.stderr.write(`[acp:${this.opts.profileId}] ${b}`),
    );
    child.on('exit', (code) => {
      if (this.child !== child) return; // belongs to a superseded child
      // Dropped here, not just in `stop()`. A child that dies on its own leaves
      // a `ChildProcess` object behind whose `stdin` is destroyed, so keeping
      // the reference would let `assertRunning()` wave through every later
      // request into a write that goes nowhere — the exact hang the guard
      // exists to prevent, reached without anyone ever calling `stop()`.
      this.child = null;
      this.promptRuns.clear();
      for (const p of this.pending.values()) p.reject(new Error(`${this.harness} acp exited (${code})`));
      this.pending.clear();
      this.opts.onExit(code);
    });

    await this.handshake();
  }

  /**
   * The half of startup that talks protocol rather than spawning. Separate so
   * it can be tested without a subprocess, and so `doStart` no longer creates a
   * session: whether to resume an existing conversation or begin a new one is a
   * decision for the caller, made after the handshake tells us whether resuming
   * is possible at all.
   */
  private async handshake(): Promise<void> {
    const init = (await this.request(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
      },
      HANDSHAKE_TIMEOUT_MS,
    )) as {
      agentCapabilities?: { promptCapabilities?: { image?: boolean }; loadSession?: unknown; sessionCapabilities?: { list?: unknown } };
    } | null;
    this.imagePromptSupported = init?.agentCapabilities?.promptCapabilities?.image === true;
    this.loadSessionSupported = init?.agentCapabilities?.loadSession === true;
    // Not a sibling of `loadSession` and not a boolean: Hermes 0.14.0 answers
    // `sessionCapabilities: { fork: {}, list: {}, resume: {} }` (spec §2), so
    // the capability is carried by the key's *presence* and its value is an
    // empty object. `=== true` would therefore read it as unsupported and
    // silently disable the staleness check below. An explicit `false` is still
    // honoured as a refusal, in case a later agent spells it that way.
    const list = init?.agentCapabilities?.sessionCapabilities?.list;
    this.listSessionsSupported = list === true || (typeof list === 'object' && list !== null);
  }

  /** Whether this agent can resume a prior conversation (Hermes 0.14.0: yes). */
  get canLoadSession(): boolean {
    return this.loadSessionSupported;
  }

  /** Whether this agent can enumerate its stored sessions (Hermes 0.14.0: yes). */
  get canListSessions(): boolean {
    return this.listSessionsSupported;
  }

  /**
   * The ids of the conversations the agent still has. Used to check a saved id
   * before resuming it, because `session/load` is not a check: Hermes 0.14.0
   * answers `{}` — success — for a session id it has never seen. Without this
   * the tile "resumes" a conversation that does not exist, comes back empty
   * with no explanation, and keeps the dead id in `circe/state.json` forever,
   * retrying the same corpse on every later cold start.
   *
   * Returns `null`, not `[]`, for every case where the answer is unknown: the
   * agent does not support listing, the request failed, or the response was
   * not the documented shape. The distinction is load-bearing — `[]` is a real
   * answer meaning "this agent has no sessions at all", which is precisely the
   * cleared-store case the caller must act on, and conflating it with "could
   * not tell" would either re-open the defect or throw away a live session id
   * because one request failed.
   *
   * A dead client throws, as `loadSession` does and for the same reason: the
   * caller's fallback is `session/new` on this same client, which cannot work
   * either, and the launch should fail loudly now rather than 30s from now.
   */
  async listSessions(): Promise<string[] | null> {
    if (!this.listSessionsSupported) return null;
    this.assertRunning();
    try {
      // Answered identically with no params and with `{cwd}` when probed; the
      // cwd goes with it for the same reason `session/load` carries one — every
      // request this client makes describes the same working directory.
      const result = (await this.request(
        'session/list',
        { cwd: this.cwd },
        HANDSHAKE_TIMEOUT_MS,
      )) as { sessions?: unknown } | null;
      const sessions = result?.sessions;
      if (!Array.isArray(sessions)) return null;
      return sessions
        .map((s) => (s as { sessionId?: unknown } | null)?.sessionId)
        .filter((id): id is string => typeof id === 'string');
    } catch (err) {
      // Survivable: the caller falls back to attempting the load, which is the
      // behaviour of every build before listing existed.
      console.warn('Could not list ACP sessions; resuming without checking the saved id.', err);
      return null;
    }
  }

  /** Model reported by the live ACP process for this particular conversation. */
  modelForSession(sessionId: string): string | null {
    return this.child ? this.sessionModels.get(sessionId) ?? null : null;
  }

  modelsForSession(sessionId: string): SessionModels | null {
    return this.child ? this.modelChoices.get(sessionId) ?? null : null;
  }

  private rememberModels(sessionId: string, response: unknown): void {
    this.sessionModels.set(sessionId, sessionModelName(response));
    const models = parseSessionModels(response);
    if (models) this.modelChoices.set(sessionId, models);
    else this.modelChoices.delete(sessionId);
  }

  async setSessionModel(sessionId: string, modelId: string): Promise<void> {
    this.assertRunning();
    const models = this.modelChoices.get(sessionId);
    const choice = models?.availableModels.find((entry) => entry.id === modelId);
    if (!choice || !models) throw new Error('This model is not available for this conversation.');
    await this.request('session/set_model', { sessionId, modelId }, HANDSHAKE_TIMEOUT_MS);
    this.modelChoices.set(sessionId, { ...models, currentModelId: modelId });
    this.sessionModels.set(sessionId, choice.name);
  }

  async newSession(): Promise<string> {
    this.assertRunning();
    const started = performance.now();
    try {
      const session = (await this.sessionRequest(
        'session/new',
        { cwd: this.cwd },
      )) as { sessionId: string };
      this.rememberModels(session.sessionId, session);
      if (this.launch?.instructions) this.needsInstructions.add(session.sessionId);
      return session.sessionId;
    } finally {
      console.info(`[acp:${this.opts.profileId}] session/new settled after ${Math.round(performance.now() - started)}ms`);
    }
  }

  /**
   * Resumes a prior conversation. Hermes rehydrates it from its own store and
   * replays the history outbound as `session/update` notifications — Circe
   * uploads nothing.
   *
   * Returns false rather than throwing on every failure path, because every
   * failure has the same sane answer: open a fresh session. A session id can
   * legitimately go stale (the profile was deleted, the store was cleared), and
   * a tile that refuses to open because last week's conversation is gone would
   * be worse than one that starts empty.
   *
   * A dead client is the one failure that *throws* instead, because it is the
   * one where a fresh session is not the sane answer: `session/new` on the same
   * dead client cannot succeed either, and answering false here would send the
   * caller off to burn the full 30s handshake timeout before the user is told
   * anything. The capability check comes first, so a client that was never
   * started still answers the documented false rather than throwing.
   */
  async loadSession(sessionId: string): Promise<boolean> {
    if (!this.loadSessionSupported) return false;
    this.assertRunning();
    try {
      const result = await this.sessionRequest(
        'session/load',
        { cwd: this.cwd, sessionId },
      );
      this.rememberModels(sessionId, result);
      if (this.launch?.instructions) this.needsInstructions.add(sessionId);
      return true;
    } catch (err) {
      this.sessionModels.delete(sessionId);
      this.modelChoices.delete(sessionId);
      console.warn(`Could not resume ACP session ${sessionId}; starting a new one.`, err);
      return false;
    }
  }

  private async sessionRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    const servers = this.contextToolsRejected ? [] : this.opts.mcpServers ?? [];
    try { return await this.request(method, { ...params, mcpServers: servers }, HANDSHAKE_TIMEOUT_MS); }
    catch (error) {
      if (!servers.length || !(error instanceof Error) || !/mcp|invalid.*param|unsupported/i.test(error.message)) throw error;
      this.contextToolsRejected = true;
      // Validation errors can echo headers, so never log their payload or token.
      console.warn(`This ${harnessLabel(this.harness)} version declined Circe context tools. Continuing without agent source tools.`);
      return this.request(method, { ...params, mcpServers: [] }, HANDSHAKE_TIMEOUT_MS);
    }
  }

  // No timeout on session/prompt: a real agent turn can legitimately run for
  // minutes (reasoning, tool calls, network round-trips). Any timeout short enough
  // to be useful would abort real work, and any value long enough to be safe
  // wouldn't catch anything — killing a working agent mid-thought is worse than
  // the hang it would prevent. If the process actually dies, the `exit` handler
  // above still rejects every pending request, prompt included.
  async prompt(sessionId: string, text: string, images: ImageAttachment[] = []): Promise<void> {
    this.assertRunning();
    if (images.length && !this.imagePromptSupported) throw new Error(`This ${harnessLabel(this.harness)} agent does not support image attachments. Use an agent with image support.`);
    const blocks: Array<Record<string, string>> = [...(text ? [{ type: 'text', text }] : []), ...images.map(({ data, mimeType }) => ({ type: 'image', data, mimeType }))];
    const existing = this.promptRuns.get(sessionId);
    if (existing) {
      existing.permissionEpoch = {};
      existing.blocks.push(...blocks);
      if (!existing.interrupting) {
        existing.interrupting = true;
        this.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
      }
      return existing.completion;
    }

    const run = { blocks, interrupting: false, permissionEpoch: {}, completion: Promise.resolve() };
    const child = this.child;
    this.promptRuns.set(sessionId, run);
    run.completion = (async () => {
      try {
        do {
          // Hermes must acknowledge cancellation before the next prompt, or it
          // queues that prompt behind the old turn. Preserve rapid corrections
          // (including images) together while the cancelled turn winds down.
          if (this.child !== child) throw new Error('ACP connection changed during interruption');
          this.assertRunning();
          const prompt = run.blocks.splice(0);
          if (this.needsInstructions.has(sessionId) && this.launch?.instructions) {
            const firstText = prompt.find((block) => block.type === 'text');
            if (firstText) firstText.text = withAgentInstructions(firstText.text ?? '', this.launch.instructions);
            else prompt.unshift({ type: 'text', text: withAgentInstructions('', this.launch.instructions) });
          }
          run.interrupting = false;
          await this.request('session/prompt', { sessionId, prompt });
          if (!run.interrupting) this.needsInstructions.delete(sessionId);
        } while (run.blocks.length);
      } finally {
        if (this.promptRuns.get(sessionId) === run) this.promptRuns.delete(sessionId);
      }
    })();
    // All callers finish with the latest turn, so a cancelled turn cannot
    // clear the renderer's busy state or approvals for its replacement.
    return run.completion;
  }

  // Returns the client to a genuinely restartable state and leaves nothing behind
  // for a killed child to act on later. Clearing only `child` would leave
  // `startPromise` cached (so a later start() replays the stale settled promise
  // instead of spawning), the capability flags set (so a later loadSession() or
  // listSessions() would attempt a request against a null child instead of
  // correctly refusing),
  // `pending` requests waiting on an `exit` event that may arrive late or never
  // (the exit-identity check above would in fact ignore it, since `this.child`
  // is about to become a different process or null), and a trailing partial
  // line in `buffer` that would otherwise get concatenated onto the next
  // child's first stdout chunk. `nextId` is left alone: monotonic ids across
  // restarts are harmless and avoid any chance of id reuse.
  stop(): void {
    this.lifecycle++;
    this.needsInstructions.clear();
    this.child?.kill();
    this.child = null;
    this.promptRuns.clear();
    this.startPromise = null;
    this.loadSessionSupported = false;
    this.imagePromptSupported = false;
    this.listSessionsSupported = false;
    this.buffer = '';
    this.sessionModels.clear();
    this.modelChoices.clear();
    for (const p of this.pending.values()) p.reject(new Error('ACP client stopped'));
    this.pending.clear();
  }

  private onData(chunk: string): void {
    const { frames, rest } = parseFrames(this.buffer + chunk);
    this.buffer = rest;
    for (const frame of frames) this.handle(frame as Record<string, unknown>);
  }

  private handle(msg: Record<string, unknown>): void {
    // A reply to something we asked.
    if (typeof msg.id === 'number' && !('method' in msg)) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
      return;
    }
    // A streaming update from the agent. ACP wraps the interesting part one
    // level down: params are `{ sessionId, update: { sessionUpdate, ... } }`,
    // and `sessionUpdate` — the discriminator every consumer branches on —
    // lives on the inner object, never on `params` itself. Forwarding
    // `params` handed the renderer an object whose `sessionUpdate` was always
    // `undefined`, so no branch ever fired and no reply was ever displayed.
    // The inner object is what goes out; the outer `sessionId` goes out too,
    // separately, because one client now serves several sessions and it is the
    // only thing that says which one this update belongs to.
    if (msg.method === 'session/update') {
      const params = (msg.params ?? {}) as { sessionId?: unknown; update?: unknown };
      const { sessionId, update } = params;
      if (typeof sessionId === 'string' && update && typeof update === 'object') {
        // Only Circe can attest which context it supplied or resolve its UI state.
        if (typeof (update as AcpUpdate).sessionUpdate === 'string' && String((update as AcpUpdate).sessionUpdate).startsWith('circe/')) return;
        if (this.promptRuns.get(sessionId)?.interrupting) return;
        this.opts.onUpdate(sessionId, update as AcpUpdate);
      }
      return;
    }
    // Hermes is blocked waiting for this response. Forward a usable request to
    // the tile and fail closed on every malformed, missing, or rejected path.
    if (msg.method === 'session/request_permission' && typeof msg.id === 'number') {
      const id = msg.id;
      const params = (msg.params ?? {}) as {
        sessionId?: unknown;
        options?: PermissionOption[];
        toolCall?: {
          title?: unknown;
          rawInput?: { command?: unknown; description?: unknown };
        };
      };
      const cancel = () =>
        this.send({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } });
      if (typeof params.sessionId === 'string' && this.promptRuns.get(params.sessionId)?.interrupting) {
        cancel();
        return;
      }
      const raw = params.toolCall?.rawInput ?? {};
      const command =
        typeof raw.command === 'string' && raw.command.trim()
          ? raw.command
          : typeof params.toolCall?.title === 'string'
            ? params.toolCall.title.trim()
            : '';

      if (!command || !this.opts.onPermission) {
        cancel();
        return;
      }

      const sessionId = typeof params.sessionId === 'string' ? params.sessionId : undefined;
      const run = sessionId ? this.promptRuns.get(sessionId) : undefined;
      const epoch = run?.permissionEpoch;
      const child = this.child;
      const canAllowTask = !!run && optionIdFor('allow_task', params.options) !== null;
      const description = typeof raw.description === 'string' ? raw.description : '';
      void this.opts.onPermission({
        id, description, command,
        ...(canAllowTask ? { canAllowTask: true } : {}),
        ...(typeof params.sessionId === 'string' ? { sessionId: params.sessionId } : {}),
      }).then(
        (choice) => {
          if (this.child !== child) return; // Never reply to a replacement connection.
          if (run && (this.promptRuns.get(sessionId!) !== run || run.interrupting || run.permissionEpoch !== epoch)) return cancel();
          if (choice === 'allow_task' && !canAllowTask) return cancel();
          const optionId = optionIdFor(choice, params.options);
          if (!optionId) return cancel();
          this.send({
            jsonrpc: '2.0',
            id,
            result: { outcome: { outcome: 'selected', optionId } },
          });
        },
        cancel,
      );
    }
  }

  /**
   * `timeoutMs` is only passed by the handshake (`initialize`, `session/new`) —
   * see the comment on `prompt()` for why `session/prompt` deliberately omits it.
   */
  private request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`${this.harness} acp handshake timed out waiting for ${method}`));
        }, timeoutMs);
      }
      this.pending.set(id, {
        resolve: (v) => {
          if (timer) clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          if (timer) clearTimeout(timer);
          reject(e);
        },
      });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  private send(msg: unknown): void {
    this.child?.stdin?.write(`${JSON.stringify(msg)}\n`);
  }
}
