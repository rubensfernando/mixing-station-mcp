import type { MixingStationHttp } from './client/http.js';
import { channelAt, channelRef, type ConsoleReader, resolveChannel } from './console.js';
import { MixingStationError } from './errors.js';
import { readValue } from './values.js';

/** A channel or IDCA as a person names it: a 0-based index, or a label or name. */
export type Selector = number | string;

export interface Idca {
  /** 0-based: `idca.<index>` in the parameter tree. */
  index: number;
  /** 1-based, as "IDCA 1" in the Mixing Station UI. */
  number: number;
  name: string;
  members: { index: number; label: string; name: string | null }[];
  levelDb: number;
  muted: boolean;
}

/**
 * Mixing Station's IDCAs. Observed on 3.2.4 (#8): a create answers an index one too high, and a create
 * with a member the app cannot resolve answers HTTP 400 yet leaves an empty IDCA. So members are resolved
 * here first, and every change reads the list back.
 */
export class Idcas {
  constructor(
    private readonly http: MixingStationHttp,
    private readonly reader: ConsoleReader,
  ) {}

  async list(): Promise<Idca[]> {
    await this.reader.requireConnected();
    const { dcas } = await this.http.get<{ dcas: { index: number; members: { type: number; offset: number }[] }[] }>('/app/idcas');
    const [info, channels] = await Promise.all([this.reader.consoleInfo(), this.reader.channels()]);
    const idcas: Idca[] = [];
    for (const dca of dcas) {
      const at = (leaf: string) => readValue(this.http, `idca.${dca.index}.${leaf}`);
      const members = dca.members.flatMap((ref) => {
        const channel = channels.find((c) => c.index === channelAt(info, ref));
        return channel ? [{ index: channel.index, label: channel.label, name: channel.name }] : [];
      });
      idcas.push({
        index: dca.index,
        number: dca.index + 1,
        name: String(await at('cfg.name')),
        members,
        levelDb: Number(await at('mix.lvl')),
        muted: (await at('mix.on')) === false,
      });
    }
    return idcas;
  }

  /** The IDCA by 0-based index or by name. */
  async find(selector: Selector): Promise<Idca> {
    const idcas = await this.list();
    if (typeof selector === 'number') {
      const found = idcas.find((i) => i.index === selector);
      if (!found) throw new MixingStationError(`There is no IDCA with index ${selector}. ${describe(idcas)}`);
      return found;
    }
    const matches = idcas.filter((i) => i.name.toLowerCase() === selector.trim().toLowerCase());
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) {
      throw new MixingStationError(`More than one IDCA is called "${selector}": ${matches.map((i) => `IDCA ${i.number}`).join(', ')}. Give its index instead.`);
    }
    throw new MixingStationError(`No IDCA is called "${selector}". ${describe(idcas)}`);
  }

  async create(members: Selector[]): Promise<Idca> {
    const refs = await this.refs(members);
    const before = (await this.list()).length;
    await this.http.post('/app/idcas', { members: refs });
    const after = await this.list();
    // A new IDCA goes at the end; the app's answer names the wrong index.
    const created = after[before];
    if (!created) throw new MixingStationError('Mixing Station did not add the IDCA. Call list_idcas to check.');
    return created;
  }

  async setMembers(idca: Idca, members: Selector[]): Promise<void> {
    await this.http.post(`/app/idcas/${idca.index}`, { members: await this.refs(members) });
  }

  async delete(idca: Idca): Promise<void> {
    await this.http.post(`/app/idcas/${idca.index}/delete`, {});
  }

  /** Puts the IDCAs in the given order; every IDCA must appear once. */
  async reorder(order: Selector[]): Promise<void> {
    const count = (await this.list()).length;
    const indices = [];
    for (const selector of order) indices.push((await this.find(selector)).index);
    if (indices.length !== count || new Set(indices).size !== count) {
      throw new MixingStationError(`Give every IDCA once, in the new order: there are ${count}.`);
    }
    await this.http.post('/app/idcas/rearrange', { newIndices: indices });
  }

  /** The labels of the given channels, resolved as a create or member change would resolve them. */
  async labels(members: Selector[]): Promise<string[]> {
    const channels = await this.reader.channels();
    return members.map((m) => resolveChannel(channels, typeof m === 'number' ? { index: m } : { name: m }).label);
  }

  private async refs(members: Selector[]) {
    const [info, channels] = await Promise.all([this.reader.consoleInfo(), this.reader.channels()]);
    return members.map((m) => channelRef(info, resolveChannel(channels, typeof m === 'number' ? { index: m } : { name: m }).index));
  }
}

function describe(idcas: Idca[]): string {
  return idcas.length ? `IDCAs: ${idcas.map((i) => `${i.index} "${i.name}"`).join(', ')}.` : 'There are no IDCAs.';
}
