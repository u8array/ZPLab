import { describe, it, expect } from 'vitest';
import bwipjs from 'bwip-js/browser';
import { measureBarcodeFootprintDotsWith, type BwipEngine } from '@zplab/core/lib/barcodeDims';
import { ObjectRegistry, type LeafObject } from '@zplab/core/registry';
import { defaultPaletteRows } from './paletteTypes';
import { resolveAddable, addablesInGroup, paletteDragData, PALETTE_PRESET_IDS } from './palettePresets';
import { PALETTE_GROUPS } from '../components/Palette/paletteGroups';
import en from '../locales/en';

describe('paletteTypes', () => {
  it('defaultPaletteRows are the curated favorites, each resolvable', () => {
    const rows = defaultPaletteRows();
    expect(rows.map((r) => r.entryId)).toEqual(['text', 'box', 'line', 'image', 'code128', 'qrcode']);
    for (const r of rows) expect(resolveAddable(r.entryId, en), r.entryId).not.toBeNull();
    // Row id equals the entry id for defaults (unique + stable for reorder).
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });

  it('every preset is reachable via flat browse (no orphan preset)', () => {
    const browseIds = new Set(PALETTE_GROUPS.flatMap((g) => addablesInGroup(g.key, en).map((e) => e.id)));
    for (const id of PALETTE_PRESET_IDS) expect(browseIds.has(id), id).toBe(true);
  });

  it('the legacy group holds the rarely-supported symbologies (Code 49, TLC39)', () => {
    const ids = addablesInGroup('legacy', en).map((e) => e.id);
    expect(ids).toContain('code49');
    expect(ids).toContain('tlc39');
  });

  it('the GS1 DataMatrix preset follows datamatrix and seeds gs1:true', () => {
    const ids = addablesInGroup('code-2d', en).map((e) => e.id);
    expect(ids[ids.indexOf('datamatrix') + 1]).toBe('datamatrix-gs1');
    // No content seed: an empty GS1 field opens the builder on its use-case
    // presets instead of a sample element string.
    expect(resolveAddable('datamatrix-gs1', en)).toMatchObject({
      type: 'datamatrix',
      propsOverride: { gs1: true },
    });
    expect((resolveAddable('datamatrix-gs1', en)?.propsOverride as { content?: string }).content).toBeUndefined();
  });

  it('places the ITF-14 preset after interleaved2of5 and seeds the mode', () => {
    const ids = addablesInGroup('code-1d', en).map((e) => e.id);
    expect(ids[ids.indexOf('interleaved2of5') + 1]).toBe('interleaved2of5-itf14');
    expect(resolveAddable('interleaved2of5-itf14', en)).toMatchObject({
      type: 'interleaved2of5',
      label: 'ITF-14',
      propsOverride: { itf14: true },
    });
  });

  it('declares the ITF-14 preset at the size its blank field draws', () => {
    const preset = resolveAddable('interleaved2of5-itf14', en);
    if (!preset) throw new Error('no ITF-14 preset');
    const props = { ...ObjectRegistry.interleaved2of5.defaultProps, ...preset.propsOverride };
    expect(props).toMatchObject({ moduleWidth: 4, height: 254 });
    const blank = { id: 'p', type: 'interleaved2of5', x: 0, y: 0, rotation: 0, props } as LeafObject;
    const drawn = measureBarcodeFootprintDotsWith(bwipjs as unknown as BwipEngine, blank, 8);
    expect(preset.dropSize).toEqual({ width: drawn?.w, height: drawn?.h });
    expect(paletteDragData(preset)).toMatchObject({ type: 'interleaved2of5', propsOverride: preset.propsOverride, dropSize: preset.dropSize });
  });
});
