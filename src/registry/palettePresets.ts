import { ObjectRegistry, getEntry } from '@zplab/core/registry';
import type { ObjectGroup } from '@zplab/core/types/LabelObject';
import type { Translations } from '../locales';
import type { PaletteDragData } from '../dnd/types';

export const ITF14_LABEL = 'ITF-14';

/** A palette / context-menu entry that spawns an object. `id` is the stable
 *  identity (registry type, or a preset id like `line-diagonal`); `type` is the
 *  registry type to instantiate, `propsOverride` the preset's prop seed. Single
 *  source so the palette, the "add here" context menu, and favorites stay in
 *  sync instead of each rebuilding from raw registry types. */
export interface AddableEntry {
  id: string;
  type: string;
  icon: string;
  zplCmd?: string;
  label: string;
  propsOverride?: object;
  /** Upright dots of a preset that outgrows the size of its type. */
  dropSize?: { width: number; height: number };
}

export const paletteDragData = (entry: AddableEntry): PaletteDragData => ({ type: entry.type, propsOverride: entry.propsOverride, dropSize: entry.dropSize, entryId: entry.id });

/** Extra entries that spawn an existing type in a preset mode (diagonal line,
 *  filled box, text ^FB/^TB). The badge shows the mode-specific command. */
interface PalettePreset {
  id: string;
  type: string;
  icon: string;
  zplCmd: string;
  label: (t: Translations) => string;
  propsOverride: object;
  dropSize?: AddableEntry['dropSize'];
}

const PALETTE_PRESETS: PalettePreset[] = [
  { id: 'line-diagonal', type: 'line', icon: '╱', zplCmd: '^GD',
    label: (t) => t.types.lineDiagonal, propsOverride: { angle: 45 } },
  { id: 'box-filled', type: 'box', icon: '■', zplCmd: '^GB',
    label: (t) => t.types.boxFilled, propsOverride: { filled: true } },
  { id: 'text-fb', type: 'text', icon: '¶', zplCmd: '^FB',
    label: (t) => t.registry.text.modeFieldBlock, propsOverride: { blockWidth: 400, blockLines: 3 } },
  { id: 'text-tb', type: 'text', icon: '▭', zplCmd: '^TB',
    label: (t) => t.registry.text.modeTextBlock, propsOverride: { textMode: 'tb', blockWidth: 400, blockHeight: 120 } },
  { id: 'text-serial', type: 'text', icon: '#', zplCmd: '^SN',
    label: (t) => t.types.serial, propsOverride: { content: '001', serial: { increment: 1, zplMode: 'SN' } } },
  // GS1 presets start empty on purpose: the builder then opens on its use-case
  // presets instead of a sample element string the user has to replace.
  { id: 'datamatrix-gs1', type: 'datamatrix', icon: '▩', zplCmd: '^BX',
    label: (t) => t.types.datamatrixGs1, propsOverride: { gs1: true } },
  { id: 'code128-gs1', type: 'code128', icon: '|||', zplCmd: '^BC',
    label: (t) => t.types.code128Gs1, propsOverride: { gs1: true } },
  // At 8 dpmm these are the GS1 minimums for general distribution.
  { id: 'interleaved2of5-itf14', type: 'interleaved2of5', icon: 'ITF', zplCmd: '^B2',
    label: () => ITF14_LABEL, propsOverride: { itf14: true, moduleWidth: 4, height: 254 },
    dropSize: { width: 324, height: 289 } },
];

const PRESET_BY_ID = new Map(PALETTE_PRESETS.map((p) => [p.id, p]));

/** All preset ids; the test guards each stays reachable in a curated row. */
export const PALETTE_PRESET_IDS: readonly string[] = PALETTE_PRESETS.map((p) => p.id);

function presetEntry(p: PalettePreset, t: Translations): AddableEntry {
  return { id: p.id, type: p.type, icon: p.icon, zplCmd: p.zplCmd, label: p.label(t), propsOverride: p.propsOverride, dropSize: p.dropSize };
}

/** Display name for a leaf type: localized override, registry label, raw type. */
export function typeLabelFor(type: string, t: Translations): string {
  return (t.types as Record<string, string>)[type] ?? getEntry(type)?.label ?? type;
}

function registryEntry(type: string, t: Translations): AddableEntry | null {
  const def = getEntry(type);
  if (!def) return null;
  return { id: type, type, icon: def.icon, zplCmd: def.zplCmd, label: typeLabelFor(type, t) };
}

/** Resolve an entry by id (registry type or preset id); null if unknown. Used
 *  by favorites, which store ids. */
export function resolveAddable(id: string, t: Translations): AddableEntry | null {
  const preset = PRESET_BY_ID.get(id);
  return preset ? presetEntry(preset, t) : registryEntry(id, t);
}

/** `baseIds` with each preset spliced in after its base type. One interleave
 *  rule so a base type and its presets always browse together. */
function withPresetVariants(baseIds: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of baseIds) {
    out.push(id);
    for (const p of PALETTE_PRESETS) if (p.type === id) out.push(p.id);
  }
  return out;
}

/** Addable ids for a group: registry types in registry order, presets interleaved. */
function addableIdsInGroup(group: ObjectGroup): string[] {
  const types = Object.entries(ObjectRegistry)
    .filter(([, def]) => def.group === group)
    .map(([type]) => type);
  return withPresetVariants(types);
}

/** Addable entries for a group in {@link addableIdsInGroup} order. */
export function addablesInGroup(group: ObjectGroup, t: Translations): AddableEntry[] {
  return addableIdsInGroup(group)
    .map((id) => resolveAddable(id, t))
    .filter((e): e is AddableEntry => e !== null);
}
