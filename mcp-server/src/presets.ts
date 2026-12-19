import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MixingStationHttp } from './client/http.js';
import type { ConsoleInformation } from './client/types.js';
import type { Channel, ConsoleReader } from './console.js';
import { MixingStationError } from './errors.js';

/** How Mixing Station identifies a channel in scenes and presets: type number, then offset among channels with it. */
interface ChannelRef {
  type: number;
  offset: number;
}

type PresetData = { main?: { generic?: Record<string, unknown> } };
type Scene = { data: { ch?: { ref: ChannelRef; data: PresetData }[] } };

interface SavedScene {
  kind: 'scene';
  model: string;
  savedAt: string;
  scene: Scene;
}

interface SavedChannelPreset {
  kind: 'channelPreset';
  model: string;
  channelType: string;
  typeNumber: number;
  savedAt: string;
  preset: { data: PresetData };
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$/;
const FOLDERS = { scene: 'scenes', channelPreset: 'channel-presets' } as const;
const POLL_MS = 50;
const RECALL_TIMEOUT_MS = 30_000;
/** The app can report the previous recall's `idle` for a moment before the new one starts loading. */
const QUIET_MS = 1_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Mixing Station scenes and channel presets, saved as files so their JSON never passes through the model.
 * Observed on 3.2.4 (#6): a recall applies values as saved, above any ceiling, and the app accepts a scene
 * from another model or a preset on another channel type without complaint, so this class checks both.
 */
export class Presets {
  constructor(
    private readonly http: MixingStationHttp,
    private readonly reader: ConsoleReader,
    private readonly dir: string,
  ) {}

  async saveScene(name: string, overwrite: boolean): Promise<Record<string, unknown>> {
    const model = await this.model();
    const scene = await this.http.post<Scene>('/app/presets/scenes/create', {});
    await this.write('scene', name, { kind: 'scene', model, savedAt: new Date().toISOString(), scene } satisfies SavedScene, overwrite);
    return { saved: name, model, kind: 'scene' };
  }

  async saveChannelPreset(name: string, channel: Channel, overwrite: boolean): Promise<Record<string, unknown>> {
    const model = await this.model();
    const src = await this.refOf(channel);
    const preset = await this.http.post<{ data: PresetData }>('/app/presets/channel/create', { src, scope: -1 });
    const saved: SavedChannelPreset = {
      kind: 'channelPreset',
      model,
      channelType: channel.type,
      typeNumber: src.type,
      savedAt: new Date().toISOString(),
      preset,
    };
    await this.write('channelPreset', name, saved, overwrite);
    return { saved: name, model, kind: 'channelPreset', channel: channel.label };
  }

  async list(): Promise<Record<string, unknown>> {
    const scenes = (await this.all<SavedScene>('scene')).map(({ name, file }) => ({ name, model: file.model, savedAt: file.savedAt }));
    const channelPresets = (await this.all<SavedChannelPreset>('channelPreset')).map(({ name, file }) => ({
      name,
      model: file.model,
      channelType: file.channelType,
      savedAt: file.savedAt,
    }));
    return { scenes, channelPresets };
  }

  /** A saved scene, checked against the open model, with the faders it would set above `ceilingDb`. */
  async scene(name: string, ceilingDb: number): Promise<{ file: SavedScene; model: string; hot: string[] }> {
    const file = await this.read<SavedScene>('scene', name);
    const model = await this.sameModel(file.model, `scene "${name}"`, 'recalled');
    const info = await this.reader.consoleInfo();
    const channels = await this.reader.channels();
    const hot = (file.scene.data.ch ?? []).flatMap(({ ref, data }) => {
      const level = data.main?.generic?.['mix.lvl'];
      const index = indexOf(info, ref);
      const channel = channels.find((c) => c.index === index);
      return typeof level === 'number' && level > ceilingDb && channel ? [`${channel.label} at ${Math.round(level * 10) / 10} dB`] : [];
    });
    return { file, model, hot };
  }

  async applyScene(name: string, file: SavedScene): Promise<Record<string, unknown>> {
    await this.http.post('/app/presets/scenes/apply', file.scene);
    return { applied: name, recall: await this.followRecall(`scene "${name}"`) };
  }

  /** A saved preset, checked against the open model and the destination channel's type. */
  async channelPreset(name: string, channel: Channel): Promise<{ file: SavedChannelPreset; dest: ChannelRef }> {
    const file = await this.read<SavedChannelPreset>('channelPreset', name);
    await this.sameModel(file.model, `preset "${name}"`, 'applied');
    const dest = await this.refOf(channel);
    if (dest.type !== file.typeNumber) {
      throw new MixingStationError(
        `The preset "${name}" comes from ${article(file.channelType)} channel; ${channel.label} is ${article(channel.type)}. Nothing was applied.`,
      );
    }
    return { file, dest };
  }

  /** The scope bits of the named sections; all sections when none are named. */
  async scope(sections: string[] | undefined): Promise<number> {
    if (!sections || sections.length === 0) return -1;
    const { channel } = await this.http.get<{ channel: { name: string; bitPos: number }[] }>('/app/presets/scopes');
    return sections.reduce((bits, section) => {
      const found = channel.find((s) => s.name.toLowerCase() === section.trim().toLowerCase());
      if (!found) throw new MixingStationError(`No preset section is called "${section}". Sections: ${channel.map((s) => s.name).join(', ')}.`);
      return bits | (1 << found.bitPos);
    }, 0);
  }

  async applyChannelPreset(name: string, file: SavedChannelPreset, dest: ChannelRef, scope: number): Promise<string> {
    await this.http.post('/app/presets/channel/apply', { data: file.preset.data, scope, channel: dest });
    return this.followRecall(`preset "${name}"`);
  }

  private async model(): Promise<string> {
    await this.reader.requireConnected();
    const mixer = await this.reader.currentMixer();
    return mixer.currentModel ?? 'unknown';
  }

  private async sameModel(saved: string, what: string, verb: string): Promise<string> {
    const model = await this.model();
    if (saved !== model) {
      throw new MixingStationError(`The ${what} was saved on ${article(saved)}, but Mixing Station has ${article(model)} open. Nothing was ${verb}.`);
    }
    return model;
  }

  private async refOf(channel: Channel): Promise<ChannelRef> {
    const info = await this.reader.consoleInfo();
    const type = info.channelTypes.find((t) => channel.index >= t.offset && channel.index < t.offset + t.count)!;
    const before = info.channelTypes.filter((t) => t.type === type.type && t.offset < type.offset).reduce((n, t) => n + t.count, 0);
    return { type: type.type, offset: before + channel.index - type.offset };
  }

  /** Follows the recall until the app is idle again, then reports the app's error for it, if any. */
  private async followRecall(what: string): Promise<string> {
    const started = Date.now();
    let loading = false;
    let state = '';
    while (Date.now() - started < RECALL_TIMEOUT_MS) {
      state = (await this.http.get<{ state?: string }>('/app/presets/state')).state ?? 'idle';
      if (state !== 'idle') loading = true;
      else if (loading || Date.now() - started >= QUIET_MS) break;
      await sleep(POLL_MS);
    }
    if (state !== 'idle') throw new MixingStationError(`Mixing Station was still recalling the ${what} after ${RECALL_TIMEOUT_MS / 1000} s (${state}).`);
    const { msg } = await this.http.get<{ msg?: string }>('/app/presets/lastError');
    if (msg) throw new MixingStationError(`Mixing Station recalled the ${what} with an error: ${msg}`);
    return state;
  }

  private path(kind: keyof typeof FOLDERS, name: string): string {
    if (!NAME.test(name)) {
      throw new MixingStationError(
        `"${name}" cannot be used as a name: use up to 64 letters, digits, spaces, "-", or "_", starting with a letter or digit.`,
      );
    }
    return join(this.dir, FOLDERS[kind], `${name}.json`);
  }

  private async write(kind: keyof typeof FOLDERS, name: string, content: unknown, overwrite: boolean): Promise<void> {
    const path = this.path(kind, name);
    await mkdir(join(this.dir, FOLDERS[kind]), { recursive: true });
    try {
      await writeFile(path, JSON.stringify(content), { flag: overwrite ? 'w' : 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new MixingStationError(`A ${describe(kind)} named "${name}" is already saved. Pick another name, or pass "overwrite": true.`);
      }
      throw error;
    }
  }

  private async read<T>(kind: keyof typeof FOLDERS, name: string): Promise<T> {
    const path = this.path(kind, name);
    try {
      return JSON.parse(await readFile(path, 'utf8')) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const saved = (await this.all(kind)).map((s) => s.name);
      throw new MixingStationError(
        `No ${describe(kind)} named "${name}" is saved. ${saved.length ? `Saved ${describe(kind)}s: ${saved.join(', ')}.` : 'None is saved yet.'}`,
      );
    }
  }

  private async all<T>(kind: keyof typeof FOLDERS): Promise<{ name: string; file: T }[]> {
    const folder = join(this.dir, FOLDERS[kind]);
    const names = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [] as string[];
      throw error;
    });
    const saved = [];
    for (const entry of names.filter((n) => n.endsWith('.json')).sort()) {
      const name = entry.slice(0, -'.json'.length);
      if (NAME.test(name)) saved.push({ name, file: JSON.parse(await readFile(join(folder, entry), 'utf8')) as T });
    }
    return saved;
  }
}

function indexOf(info: ConsoleInformation, ref: ChannelRef): number | undefined {
  let seen = 0;
  for (const t of info.channelTypes.filter((c) => c.type === ref.type)) {
    if (ref.offset < seen + t.count) return t.offset + ref.offset - seen;
    seen += t.count;
  }
  return undefined;
}

function describe(kind: keyof typeof FOLDERS): string {
  return kind === 'scene' ? 'scene' : 'channel preset';
}

/** "an Input", "a Qu24": by the first letter, which reads right for these names. */
function article(word: string): string {
  return `${/^[AEIOU]/i.test(word) ? 'an' : 'a'} ${word}`;
}
