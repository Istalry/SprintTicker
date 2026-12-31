/**
 * A fake BUSY Bar that answers HTTP the way firmware 1.2.4 does -- or 1.3.1,
 * whose `.anim` files are another format -- and checks every request against
 * the hardware contract in CLAUDE.md section 4.
 *
 * The screen model is the part of the firmware's canvas service (`canvas.c`)
 * that decides when the device's screen closes:
 *
 * - A draw merges by element id and opens the screen if it was closed.
 * - A removal by `element_ids` checks every id before removing any: one
 *   missing id is a 400 and nothing goes. On a closed screen it is a 400.
 * - Whatever empties the element set closes the screen. A full DELETE on a
 *   closed screen does nothing and answers 200.
 * - Removing a playing animation by id hangs the bar now and then; this one
 *   answers, and reports it.
 * - An upload over an `.anim` an element is playing answers 508.
 * - An `.anim` in a format the firmware does not read is stored and drawn
 *   with 200s, and shows the load-error placeholder; this one reports it.
 *
 * Every rule a real bar was measured breaking on is a {@link RuleId}. A test
 * ends with `expectClean()`, so a code path that breaks one fails in CI
 * rather than on the user's desk -- which is where the 2026-10-05 hang, two
 * clears closing the screen without the settle, was found.
 *
 * **A rule measured on the bar belongs here.** When the probe finds a new way
 * to hang or reboot the device, add it as a rule, and every test that drives
 * the display starts checking it.
 */

import { BLANK_ANIMATION_FILE } from '../../src/main/hardware/blank-animation';
import { animFormatForFirmware, animFormatOf } from '../../src/shared/anim-format';

/** The ways a request can break the hardware contract. */
/** Above this, firmware 1.3.1 resets an upload over a playing `.anim` rather than answer 508; measured between 80 B and 4.5 KB. */
const UPLOAD_RESET_ABOVE_BYTES = 1024;

export type RuleId =
  /**
   * An animation removed by `element_ids`. Hung the bar on the 30th and the
   * 59th removal of the gear icon (probe) and the 13th (app), on firmware
   * 1.2.4, 2026-10-07. The driver puts animations to rest instead.
   */
  | 'animation-removed-by-id'
  /**
   * The screen closed on animations less than the settle after an element was
   * removed. The release measured safe 100 times removed the frame, waited
   * the settle, then closed; nothing shorter has been measured.
   */
  | 'close-too-soon-after-removal'
  /** The screen closed with an image and an animation both on it: hung the bar on rounds 3 and 4. */
  | 'close-with-image-and-animation'
  /** Two display or asset requests in flight at once. Nothing on the firmware is known to need it, and races between them are what the clears had. */
  | 'overlapping-display-requests'
  /** A full clear of a screen already closed, once a clear has made the panel knowable: a request with nothing to do. */
  | 'redundant-clear'
  /** A removal naming an element the device does not hold, once a clear has made the panel knowable: answered 400. */
  | 'absent-element-removal'
  /** An upload over the `.anim` an element is playing: answered 508. */
  | 'upload-over-playing-anim'
  /**
   * An animation drawn from an `.anim` whose signature the firmware does not
   * read: 1.2 reads `bicycle0`, 1.3 `bicycle1`. The upload and the draw both
   * answer 200, and the panel shows the firmware's 9x9 load-error icon
   * (its own test, `test_api_display_draw.py`, firmware 1.3.1).
   */
  | 'animation-unloadable'
  /** A body the firmware rejects, or one that reboots it: colours, text, fill colour counts, names, priority. */
  | 'contract';

export interface Violation {
  rule: RuleId;
  /** `METHOD /path` of the request that broke it. */
  request: string;
  detail: string;
  /** Milliseconds since the simulator was created. */
  atMs: number;
}

export interface ScreenClose {
  /** The element types on the panel at the moment its screen closed. */
  types: string[];
  /** How long before the close an element was last removed by id, or null if none ever was. */
  sinceLastRemovalMs: number | null;
}

export interface FirmwareSimulatorOptions {
  /** The pause the device needs between an element leaving and the screen closing on animations. */
  settleMs: number;
  /**
   * How long each display or asset request takes to answer. Zero answers at
   * once, and no two requests can then overlap; a latency is what lets a test
   * see requests racing.
   */
  latencyMs?: number | (() => number);
  /**
   * Allowance on timing rules, for real timers firing a millisecond early.
   * Zero under fake timers.
   */
  timingToleranceMs?: number;
  /** What `GET /api/status` reports as `firmware.version`. Default `1.2.4`. */
  firmwareVersion?: string;
}

/** Same rule as the driver's `ASSET_FILENAME_REGEX`, restated so a drift between them is visible. */
const ASSET_NAME = /^[a-zA-Z0-9._-]+$/;
const COLOUR = /^#[0-9A-Fa-f]{8}$/;
const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;
/** From the driver's `DEFAULT_DRAW_PRIORITY`: below it the app does not hold the display. */
const MIN_DRAW_PRIORITY = 95;

interface Element {
  type: string;
  path?: string;
}

export class FirmwareSimulator {
  public readonly elements = new Map<string, Element>();
  public readonly closes: ScreenClose[] = [];
  public readonly violations: Violation[] = [];
  /** Every request, as `METHOD /path body`. */
  public readonly requests: string[] = [];
  /** Every element set the panel has shown, for "was it ever empty" checks. */
  public readonly history: string[][] = [];
  /**
   * Every display request with when it was answered, its status and the panel
   * after it, for reading a failure: `formatTrace()` prints it.
   */
  public readonly trace: Array<{ atMs: number; request: string; status: number; panel: string[] }> = [];
  public screenOpen = false;
  /** Unreachable: every request, the status probe included, fails as a dropped link does. */
  public offline = false;
  /** The most display and asset requests ever in flight together. */
  public maxInFlight = 0;
  /** Reported by `GET /api/status`; change it with {@link updateFirmware}. */
  public firmwareVersion: string;
  /**
   * Elements the firmware could not load, drawing its load-error icon. A draw
   * of a loadable file under the same id replaces it.
   */
  public readonly placeholders = new Set<string>();

  private readonly settleMs: number;
  private readonly latency: () => number;
  private readonly toleranceMs: number;
  private readonly startedAt = Date.now();
  private lastRemovalAt: number | null = null;
  private inFlight = 0;
  /**
   * Whether a full clear has been carried out. Until then the driver cannot
   * know what a previous run left on the panel, so a clear of a closed screen
   * or a removal of an absent element is not one it could have avoided.
   */
  private everCleared = false;
  private restoreFetch: (() => void) | null = null;
  /** The signature's format of each `.anim` stored, by file name; null for neither. */
  private readonly animFormats = new Map<string, number | null>();
  /** The last PNG stored under each name, for reading what an image shows. */
  private readonly images = new Map<string, Uint8Array>();

  constructor(options: FirmwareSimulatorOptions) {
    this.settleMs = options.settleMs;
    const latency = options.latencyMs ?? 0;
    this.latency = typeof latency === 'function' ? latency : () => latency;
    this.toleranceMs = options.timingToleranceMs ?? 2;
    this.firmwareVersion = options.firmwareVersion ?? '1.2.4';
  }

  /** Replaces `globalThis.fetch` with this device until `uninstall()`. */
  public install(): this {
    const original = globalThis.fetch;
    globalThis.fetch = ((url: string, init?: RequestInit) => this.fetch(String(url), init)) as typeof fetch;
    this.restoreFetch = () => {
      globalThis.fetch = original;
    };
    return this;
  }

  public uninstall(): void {
    this.restoreFetch?.();
    this.restoreFetch = null;
  }

  /**
   * What the panel shows: its elements less the animations put to rest, which
   * stay on it showing nothing until the screen closes.
   */
  public visible(): string[] {
    return [...this.elements.entries()]
      .filter(([, el]) => el.path !== BLANK_ANIMATION_FILE)
      .map(([id]) => id)
      .sort();
  }

  public shown(): string[] {
    return [...this.elements.keys()].sort();
  }

  /** The PNG an image element shows, as uploaded, or null when it is not on the panel. */
  public imageOf(id: string): Uint8Array | null {
    const path = this.elements.get(id)?.path;
    return path ? this.images.get(path) ?? null : null;
  }

  /** On the panel, put to rest or not; see {@link isShowing}. */
  public has(id: string): boolean {
    return this.elements.has(id);
  }

  /** On the panel and not put to rest. */
  public isShowing(id: string): boolean {
    return this.visible().includes(id);
  }

  /** Violations of one rule. */
  public violationsOf(rule: RuleId): Violation[] {
    return this.violations.filter(v => v.rule === rule);
  }

  /**
   * Throws, listing every violation, unless the run broke no rule outside
   * `allow`. A test that provokes a rule on purpose names it there.
   */
  public expectClean(options: { allow?: RuleId[] } = {}): void {
    const allowed = new Set(options.allow ?? []);
    const found = this.violations.filter(v => !allowed.has(v.rule));
    if (found.length === 0) return;
    const lines = found.map(v => `  [${v.rule}] at ${v.atMs} ms, ${v.request}: ${v.detail}`);
    throw new Error(`The firmware simulator saw ${found.length} contract violation(s):\n${lines.join('\n')}`);
  }

  /**
   * What a reboot leaves: the firmware's own screen, nothing of the app's,
   * and a driver that cannot know it -- so its next clear or removal is not
   * one it could have avoided.
   */
  public reboot(): void {
    this.elements.clear();
    this.placeholders.clear();
    this.screenOpen = false;
    this.everCleared = false;
    this.snapshot();
  }

  /**
   * A firmware update: the bar goes away while it installs, then reboots on
   * the new version. The files stored before stay, in the old format.
   */
  public updateFirmware(version: string): void {
    this.firmwareVersion = version;
    this.reboot();
  }

  public async fetch(url: string, init?: RequestInit): Promise<Response> {
    if (this.offline) {
      // A request that got no answer, the status probe included, leaves the
      // driver unable to vouch for the panel, as a reboot does.
      this.everCleared = false;
      throw new TypeError('fetch failed');
    }
    const method = init?.method ?? 'GET';
    const parsed = new URL(url);
    const label = `${method} ${parsed.pathname}`;
    this.requests.push(`${label}${init?.body && typeof init.body === 'string' ? ' ' + init.body : ''}`);

    const isDisplay = parsed.pathname.startsWith('/api/display/draw') || parsed.pathname.startsWith('/api/assets/');
    if (!isDisplay) {
      // The shape `system.yaml` gives `Status`, reduced to what the driver reads.
      if (parsed.pathname === '/api/status') return this.answer(200, { firmware: { version: this.firmwareVersion } });
      return this.answer(200);
    }

    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    if (this.inFlight > 1) {
      this.violate('overlapping-display-requests', label, `${this.inFlight} display requests in flight`);
    }
    try {
      const latency = this.latency();
      if (latency > 0) await new Promise(resolve => setTimeout(resolve, latency));
      // Applied when the device answers, which is when it acted: a request
      // that is still in flight has not changed the panel yet.
      const response = this.handle(label, parsed, method, init);
      const body = typeof init?.body === 'string' ? ' ' + this.summarise(init.body) : '';
      const file = parsed.searchParams.get('file');
      this.trace.push({
        atMs: Date.now() - this.startedAt,
        request: `${label}${file ? ' ' + file : ''}${body}`,
        status: response.status,
        panel: this.shown()
      });
      return response;
    } finally {
      this.inFlight--;
    }
  }

  private handle(label: string, url: URL, method: string, init?: RequestInit): Response {
    if (url.pathname === '/api/assets/upload') {
      if (method !== 'POST') return this.answer(200);
      const file = url.searchParams.get('file') ?? '';
      if (!ASSET_NAME.test(file)) this.violate('contract', label, `asset name ${JSON.stringify(file)}`);
      if (!url.searchParams.get('application_name')) this.violate('contract', label, 'upload without application_name');
      const playing = [...this.elements.values()].some(el => el.type === 'animation' && el.path === file);
      if (playing) {
        this.violate('upload-over-playing-anim', label, `${file} is playing`);
        // Firmware 1.3.1 resets the connection instead when a few KB come
        // over it -- the stopwatch's 4.5 KB did, every time, while the empty
        // animation's 80 bytes still got the 508 (real bar, 2026-11-17).
        const size = init?.body instanceof Uint8Array ? init.body.byteLength : 0;
        if (animFormatForFirmware(this.firmwareVersion) === 1 && size > UPLOAD_RESET_ABOVE_BYTES) {
          throw Object.assign(new TypeError('fetch failed'), {
            cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
          });
        }
        return this.answer(508);
      }
      if (file.toLowerCase().endsWith('.anim')) {
        const body = init?.body;
        this.animFormats.set(file, body instanceof Uint8Array ? animFormatOf(body) : null);
      }
      if (file.toLowerCase().endsWith('.png') && init?.body instanceof Uint8Array) this.images.set(file, init.body);
      return this.answer(200);
    }
    if (url.pathname === '/api/display/draw') {
      if (method === 'POST') return this.draw(label, JSON.parse(String(init?.body)));
      if (method === 'DELETE') {
        return init?.body ? this.remove(label, JSON.parse(String(init.body)).element_ids as string[]) : this.clear(label);
      }
    }
    return this.answer(200);
  }

  private draw(label: string, payload: Record<string, unknown>): Response {
    this.checkDrawContract(label, payload);
    const elements = (payload.elements as Array<{ id: string; type: string; path?: string }>) ?? [];
    this.screenOpen = true;
    for (const el of elements) {
      this.elements.set(el.id, { type: el.type, path: el.path });
      this.placeholders.delete(el.id);
      if (el.type === 'animation' && el.path && this.animFormats.has(el.path)) {
        const readable = animFormatForFirmware(this.firmwareVersion);
        const given = this.animFormats.get(el.path);
        if (given !== readable) {
          this.placeholders.add(el.id);
          this.violate('animation-unloadable', label, `${el.id} plays ${el.path}, format ${String(given)}; firmware ${this.firmwareVersion} reads ${String(readable)}`);
        }
      }
    }
    this.snapshot();
    return this.answer(200);
  }

  private remove(label: string, ids: string[]): Response {
    const missing = ids.filter(id => !this.elements.has(id));
    if (!this.screenOpen || missing.length > 0) {
      if (this.everCleared) {
        this.violate('absent-element-removal', label, `not on the panel: ${(this.screenOpen ? missing : ids).join(', ')}`);
      }
      return this.answer(400);
    }
    // The settle is measured from removals *before* this request: a removal
    // that empties the panel closes the screen as it goes.
    const settleFrom = this.lastRemovalAt;
    const removedTypes: string[] = [];
    for (const id of ids) {
      const type = this.elements.get(id)?.type ?? 'unknown';
      removedTypes.push(type);
      if (type === 'animation') this.violate('animation-removed-by-id', label, `removed ${id}, a playing animation`);
      this.elements.delete(id);
      this.placeholders.delete(id);
    }
    this.lastRemovalAt = Date.now();
    this.snapshot();
    if (this.elements.size === 0) this.close(label, removedTypes, settleFrom);
    return this.answer(200);
  }

  private clear(label: string): Response {
    const knowable = this.everCleared;
    this.everCleared = true;
    if (!this.screenOpen) {
      if (knowable) this.violate('redundant-clear', label, 'the screen is already closed');
      return this.answer(200);
    }
    const types = [...this.elements.values()].map(el => el.type);
    this.elements.clear();
    this.placeholders.clear();
    this.snapshot();
    this.close(label, types, this.lastRemovalAt);
    return this.answer(200);
  }

  /**
   * @param types What the close took off the panel.
   * @param settleFrom When an element was last removed before this close began.
   */
  private close(label: string, types: string[], settleFrom: number | null): void {
    const since = settleFrom === null ? null : Date.now() - settleFrom;
    this.closes.push({ types, sinceLastRemovalMs: since });
    if (types.includes('animation') && types.some(type => type !== 'animation')) {
      this.violate('close-with-image-and-animation', label, `closed on ${types.join(', ')}`);
    }
    if (types.includes('animation') && since !== null && since < this.settleMs - this.toleranceMs) {
      this.violate('close-too-soon-after-removal', label, `closed on an animation ${since} ms after a removal, settle is ${this.settleMs} ms`);
    }
    this.screenOpen = false;
  }

  private checkDrawContract(label: string, payload: Record<string, unknown>): void {
    if (typeof payload.application_name !== 'string' || payload.application_name === '') {
      this.violate('contract', label, 'draw without application_name');
    }
    if ('app_id' in payload) this.violate('contract', label, 'app_id is ignored by the firmware; use application_name');
    if (typeof payload.priority !== 'number' || payload.priority < MIN_DRAW_PRIORITY) {
      this.violate('contract', label, `priority ${String(payload.priority)} is below ${MIN_DRAW_PRIORITY}`);
    }
    this.checkColours(label, payload, 'payload');
    const elements = payload.elements;
    if (!Array.isArray(elements) || elements.length === 0) {
      // The schema says minItems: 1; the whole draw is a 400.
      this.violate('contract', label, 'a draw needs at least one element');
      return;
    }
    for (const el of elements as Array<Record<string, unknown>>) {
      const where = `element ${String(el.id)}`;
      this.checkColours(label, el, where);
      if (el.display === 'back') this.violate('contract', label, `${where} draws on the rear display, which the app leaves to the firmware`);
      if (el.type === 'text' && typeof el.text === 'string' && !PRINTABLE_ASCII.test(el.text)) {
        this.violate('contract', label, `${where} text is not printable ASCII`);
      }
      if ((el.type === 'image' || el.type === 'animation') && (typeof el.path !== 'string' || !ASSET_NAME.test(el.path))) {
        this.violate('contract', label, `${where} path ${JSON.stringify(el.path)}`);
      }
      if (el.type === 'rectangle') {
        // A wrong count reboots the device.
        const fill = String(el.fill ?? 'solid').toLowerCase();
        const count = Array.isArray(el.fill_colors) ? el.fill_colors.length : 0;
        const expected = fill.startsWith('gradient') ? 2 : 1;
        if (count !== expected) this.violate('contract', label, `${where} ${fill} fill with ${count} colours, needs ${expected}`);
      }
    }
  }

  /** Every field named `...color` or `...colors` must be `#RRGGBBAA`; one bad one makes the whole draw a 400. */
  private checkColours(label: string, obj: Record<string, unknown>, where: string): void {
    for (const [key, value] of Object.entries(obj)) {
      if (!/colou?rs?$/i.test(key)) continue;
      const values = Array.isArray(value) ? value : [value];
      for (const colour of values) {
        if (typeof colour !== 'string' || !COLOUR.test(colour)) {
          this.violate('contract', label, `${where} ${key} ${JSON.stringify(colour)} is not #RRGGBBAA`);
        }
      }
    }
  }

  public formatTrace(): string {
    return this.trace
      .map(t => `${String(t.atMs).padStart(6)} ms  ${t.status}  ${t.request}  -> [${t.panel.join(', ')}]`)
      .join('\n');
  }

  /** A draw's element ids and types, or a removal's ids; not the whole body. */
  private summarise(body: string): string {
    try {
      const parsed = JSON.parse(body) as { elements?: Array<{ id: string; type: string; path?: string }>; element_ids?: string[] };
      if (parsed.element_ids) return `remove ${parsed.element_ids.join(',')}`;
      if (parsed.elements) return `draw ${parsed.elements.map(el => `${el.id}:${el.type}${el.path ? '(' + el.path + ')' : ''}`).join(',')}`;
    } catch {
      // Not JSON: an upload's bytes. Nothing worth printing.
    }
    return '';
  }

  private snapshot(): void {
    this.history.push(this.shown());
  }

  private violate(rule: RuleId, request: string, detail: string): void {
    this.violations.push({ rule, request, detail, atMs: Date.now() - this.startedAt });
  }

  private answer(code: number, body: unknown = {}): Response {
    return { ok: code >= 200 && code < 300, status: code, json: async () => body, text: async () => JSON.stringify(body) } as Response;
  }
}
