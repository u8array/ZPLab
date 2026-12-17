import { FN_NUMBER_MAX } from '@zplab/core/types/Variable';
import { describe, it, expect } from 'vitest';
import { ObjectRegistry } from '@zplab/core/registry';
import { parseDesignFile, serializeDesign, CURRENT_DESIGN_SCHEMA_VERSION } from '@zplab/core/lib/designFile';
import { importZplText } from '@zplab/core/lib/zplImportService';
import type { LabelObject } from '@zplab/core/types/Group';
import type { Variable } from '@zplab/core/types/Variable';

const SAMPLE_OBJECTS: LabelObject[] = [
  {
    id: 'obj-1',
    type: 'box',
    x: 10,
    y: 10,
    rotation: 0,
    props: { width: 50, height: 30, thickness: 2, filled: false, color: 'B', rounding: 0 },
  },
];

describe('serializeDesign', () => {
  it('emits the new pages-shaped JSON', () => {
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }],
    );
    const parsed = JSON.parse(json) as { pages: { objects: LabelObject[] }[] };
    expect(parsed.pages).toHaveLength(1);
    expect(parsed.pages[0]?.objects).toHaveLength(1);
  });

  it('writes the current schemaVersion field', () => {
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }],
    );
    const parsed = JSON.parse(json) as { schemaVersion: number };
    expect(parsed.schemaVersion).toBe(CURRENT_DESIGN_SCHEMA_VERSION);
  });

  it('serializes multiple pages', () => {
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }, { objects: [] }],
    );
    const parsed = JSON.parse(json) as { pages: unknown[] };
    expect(parsed.pages).toHaveLength(2);
  });

  it('round-trips a db dataSource pointer and omits it when absent', () => {
    const ref = { kind: 'db' as const, profileId: 'p1', profileName: 'Prod', table: 'items' };
    const withRef = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }],
      [],
      null,
      ref,
    );
    const parsed = parseDesignFile(withRef);
    expect(parsed.ok && parsed.value.dataSource).toEqual(ref);

    const without = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }],
    );
    expect('dataSource' in (JSON.parse(without) as object)).toBe(false);
    const parsedWithout = parseDesignFile(without);
    expect(parsedWithout.ok && parsedWithout.value.dataSource).toBeNull();
  });

  it('drops a malformed dataSource pointer instead of rejecting the design', () => {
    const json = serializeDesign({ widthMm: 100, heightMm: 60, dpmm: 8 }, [
      { objects: SAMPLE_OBJECTS },
    ]);
    const mangled = { ...(JSON.parse(json) as object), dataSource: { kind: 'db' } };
    const parsed = parseDesignFile(JSON.stringify(mangled));
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.value.dataSource).toBeNull();
  });

  it('keeps the legacy csvMapping key on disk for a non-null mapping', () => {
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }],
      [],
      { bindings: { v1: 'sku' }, headerSnapshot: ['sku'] },
    );
    const onDisk = JSON.parse(json) as Record<string, unknown>;
    expect(onDisk.csvMapping).toEqual({ bindings: { v1: 'sku' }, headerSnapshot: ['sku'] });
    expect('columnMapping' in onDisk).toBe(false);
  });
});

describe('parseDesignFile', () => {
  it('parses the new pages-shaped JSON', () => {
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }],
    );
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.pages).toHaveLength(1);
    expect(result.value.pages[0]?.objects).toHaveLength(1);
  });

  it('drops host command lines that are not canonical and leaves no empty list behind', () => {
    const file = { schemaVersion: 5, label: { widthMm: 70, heightMm: 40, dpmm: 8 }, pages: [{ objects: [], hostCommands: ['~HS~JR', '~HS'] }, { objects: [], hostCommands: ['junk'] }], variables: [] };
    const result = parseDesignFile(JSON.stringify(file));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.pages.map((p) => p.hostCommands)).toEqual([['~HS'], undefined]);
  });

  it('conforms loaded props: a string to its set or dropped, a fraction off an integer slot, a number past its range kept', () => {
    const file = {
      schemaVersion: 5,
      label: { widthMm: 70, heightMm: 40, dpmm: 8 },
      pages: [{ objects: [
        { id: 'b', type: 'box', x: 0, y: 0, rotation: 0, props: { width: 10, height: 10, thickness: 1, filled: false, color: 'B', rounding: 12 } },
        { id: 'q', type: 'qrcode', x: 0, y: 0, rotation: 0, props: { content: 'x', magnification: 99.4, errorCorrection: 'Z', model: 2, rotation: '90' } },
        { id: 't', type: 'text', x: 0, y: 0, rotation: 0, props: { content: 'x', fontHeight: 30, fontWidth: 0, rotation: 'N', blockJustify: 'X' } },
      ] }],
      variables: [],
    };
    const result = parseDesignFile(JSON.stringify(file));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const props = result.value.pages[0]!.objects.map((o) => (o as unknown as { props: Record<string, unknown> }).props);
    expect(props[0]).toMatchObject({ rounding: 12 });
    expect(props[1]).toMatchObject({ magnification: 99, errorCorrection: 'Q', rotation: 'N' });
    expect(props[2]).not.toHaveProperty('blockJustify');
  });

  const slotFile = (variables: unknown[], overlay?: unknown) => ({
    schemaVersion: 5,
    label: { widthMm: 70, heightMm: 40, dpmm: 8 },
    pages: [{ objects: [], ...(overlay ? { overlay } : {}) }],
    variables,
  });
  const variable = (name: string, fnNumber: number) => ({ id: name, name, fnNumber, defaultValue: '' });
  const overlay = { segments: [{ kind: 'raw', text: '^XA^XZ' }], v: 3, regenSafe: true };

  it('moves a variable sharing a ^FN slot to the lowest free slot', () => {
    const r = parseDesignFile(JSON.stringify(slotFile([variable('sku', 1), variable('lot', 1), variable('qty', 2)])));
    expect(r.ok && r.value.variables.map((v) => [v.name, v.fnNumber])).toEqual([['sku', 1], ['lot', 3], ['qty', 2]]);
  });

  it('drops page overlays only when a slot moved', () => {
    const moved = parseDesignFile(JSON.stringify(slotFile([variable('sku', 1), variable('lot', 1)], overlay)));
    const kept = parseDesignFile(JSON.stringify(slotFile([variable('sku', 1), variable('lot', 2)], overlay)));
    expect(moved.ok && moved.value.pages[0]?.overlay).toBeUndefined();
    expect(kept.ok && kept.value.pages[0]?.overlay).toBeTruthy();
  });

  it('keeps a prompt the ^FN parameter can carry and removes any other', () => {
    const asked = (prompt: unknown) => ({ ...variable('sku', 1), prompt });
    const kept = parseDesignFile(JSON.stringify(slotFile([asked('Lot number')], overlay)));
    expect(kept.ok && kept.value.variables).toEqual([asked('Lot number')]);
    for (const prompt of ['Lot, number', 'Größe', '']) {
      const r = parseDesignFile(JSON.stringify(slotFile([asked(prompt)], overlay)));
      expect(r.ok && r.value.variables, prompt).toEqual([variable('sku', 1)]);
      expect(r.ok && r.value.pages[0]?.overlay, prompt).toBeTruthy();
    }
  });

  it('writes the prompt back out with the variable', () => {
    const asked = { ...variable('sku', 1), prompt: 'Lot number' };
    const json = serializeDesign({ widthMm: 70, heightMm: 40, dpmm: 8 }, [{ objects: [] }], [asked]);
    const r = parseDesignFile(json);
    expect(r.ok && r.value.variables).toEqual([asked]);
  });

  it('refuses a file whose duplicate slot has nowhere to go', () => {
    const full = Array.from({ length: FN_NUMBER_MAX }, (_, i) => variable(`v${i}`, i + 1));
    const r = parseDesignFile(JSON.stringify(slotFile([...full, variable('x', 5)], overlay)));
    expect(r).toEqual({ ok: false, error: 'fn_slots_exhausted' });
  });

  it('v1->v2: gives a legacy reverse text a black backing object', () => {
    const v1 = JSON.stringify({
      schemaVersion: 1,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [
        {
          objects: [
            {
              id: 't',
              type: 'text',
              x: 50,
              y: 50,
              rotation: 0,
              props: { content: 'Hi', fontHeight: 30, fontWidth: 0, rotation: 'N', reverse: true },
            },
          ],
        },
      ],
    });
    const result = parseDesignFile(v1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const objs = result.value.pages[0]?.objects ?? [];
    expect(objs).toHaveLength(2); // backing inserted before the text
    expect(['box', 'line']).toContain(objs[0]?.type);
    expect(objs[1]?.type).toBe('text');
  });

  it('v1->v2: drops the overlay on a page that gains a reverse backing', () => {
    const v1 = JSON.stringify({
      schemaVersion: 1,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [
        {
          objects: [
            {
              id: 't',
              type: 'text',
              x: 50,
              y: 50,
              rotation: 0,
              props: { content: 'Hi', fontHeight: 30, fontWidth: 0, rotation: 'N', reverse: true },
            },
          ],
          overlay: {
            segments: [{ kind: 'raw', text: '^XA^FR^FDHi^FS^XZ' }],
            v: 3,
            regenSafe: true,
          },
        },
      ],
    });
    const result = parseDesignFile(v1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const page = result.value.pages[0];
    expect(page?.objects).toHaveLength(2); // backing inserted
    expect(page?.overlay).toBeUndefined(); // stale overlay dropped
  });

  it('v1->v2: keeps the overlay on a page with no reverse text', () => {
    const v1 = JSON.stringify({
      schemaVersion: 1,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [
        {
          objects: SAMPLE_OBJECTS,
          overlay: {
            segments: [{ kind: 'raw', text: '^XA^FO10,10^FDx^FS^XZ' }],
            v: 3,
            regenSafe: true,
          },
        },
      ],
    });
    const result = parseDesignFile(v1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.pages[0]?.overlay).toBeDefined();
  });

  it('round-trips a page overlay through serialize + parse', () => {
    const source = '^XA^FO10,10^FDx^FS^XZ';
    const overlay = {
      segments: [
        { kind: 'raw' as const, text: '^XA' },
        { kind: 'object' as const, objectId: 'obj-1', text: '^FO10,10^FDx^FS' },
        { kind: 'raw' as const, text: '^XZ' },
      ],
      v: 3,
      regenSafe: true,
    };
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS, overlay }],
    );
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const loaded = result.value.pages[0]?.overlay;
    expect(loaded?.segments).toHaveLength(3);
    expect(loaded?.segments.map((s) => s.text).join('')).toBe(source);
  });

  it('drops a stale-version overlay (keeps the page)', () => {
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{
        objects: SAMPLE_OBJECTS,
        overlay: {
          segments: [{ kind: 'raw', text: '^XA^FDx^FS^XZ' }],
          v: 1,
          regenSafe: true,
        },
      }],
    );
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Page still loads; only the stale overlay is dropped.
    expect(result.value.pages).toHaveLength(1);
    expect(result.value.pages[0]?.overlay).toBeUndefined();
  });

  it('rejects files without a schemaVersion field', () => {
    const json = JSON.stringify({
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [{ objects: SAMPLE_OBJECTS }],
    });
    const result = parseDesignFile(json);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('invalid_schema');
  });

  it('migrates legacy gs1databar inside a nested group', () => {
    const legacyJson = JSON.stringify({
      schemaVersion: 1,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [
        {
          objects: [
            {
              id: 'g',
              type: 'group',
              x: 0,
              y: 0,
              rotation: 0,
              children: [
                {
                  id: 'g1',
                  type: 'gs1databar',
                  x: 0,
                  y: 0,
                  rotation: 0,
                  props: { content: '0112345678901', moduleWidth: 5, symbology: 1, rotation: 'N' },
                },
              ],
            },
          ],
        },
      ],
    });
    const result = parseDesignFile(legacyJson);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const group = result.value.pages[0]?.objects[0] as { children?: unknown[] };
    const child = group.children?.[0] as { props: Record<string, unknown> };
    expect(child.props.magnification).toBe(5);
    expect(child.props.moduleWidth).toBeUndefined();
  });

  it('gs1databar migration is idempotent and prefers existing magnification', () => {
    // A re-saved file may already carry both keys; the migration must
    // leave the new key intact and not overwrite it from the legacy slot.
    const mixed = JSON.stringify({
      schemaVersion: 1,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [
        {
          objects: [
            {
              id: 'g1',
              type: 'gs1databar',
              x: 0,
              y: 0,
              rotation: 0,
              props: { content: '01', moduleWidth: 9, magnification: 4, symbology: 1, rotation: 'N' },
            },
          ],
        },
      ],
    });
    const result = parseDesignFile(mixed);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const obj = result.value.pages[0]?.objects[0] as unknown as { props: Record<string, unknown> };
    expect(obj.props.magnification).toBe(4);
    expect(obj.props.moduleWidth).toBe(9); // untouched when magnification already present
  });

  it('migrates legacy gs1databar props.moduleWidth → props.magnification', () => {
    const legacyJson = JSON.stringify({
      schemaVersion: 1,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [
        {
          objects: [
            {
              id: 'g1',
              type: 'gs1databar',
              x: 0,
              y: 0,
              rotation: 0,
              props: { content: '0112345678901', moduleWidth: 4, symbology: 1, rotation: 'N' },
            },
          ],
        },
      ],
    });
    const result = parseDesignFile(legacyJson);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const obj = result.value.pages[0]?.objects[0];
    expect(obj?.type).toBe('gs1databar');
    const p = (obj as unknown as { props: Record<string, unknown> }).props;
    expect(p.magnification).toBe(4);
    expect(p.moduleWidth).toBeUndefined();
  });

  it('migrates legacy serial object type to a text field with serial prop', () => {
    const legacyJson = JSON.stringify({
      schemaVersion: 1,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [
        {
          objects: [
            {
              id: 's1',
              type: 'serial',
              x: 10,
              y: 20,
              rotation: 0,
              props: { content: '001', increment: 5, fontHeight: 30, fontWidth: 0, rotation: 'N', zplMode: 'SF' },
            },
          ],
        },
      ],
    });
    const result = parseDesignFile(legacyJson);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const obj = result.value.pages[0]?.objects[0];
    expect(obj?.type).toBe('text');
    const p = (obj as unknown as { props: Record<string, unknown> }).props;
    expect(p.serial).toEqual({ increment: 5, zplMode: 'SF' });
    expect(p.content).toBe('001');
    expect(p.increment).toBeUndefined();
    expect(p.zplMode).toBeUndefined();
  });

  it('remaps legacy tlc39 slot props (rowHeight held w2, rows held h2)', () => {
    // Slot-preserving: the re-emitted ^BT bytes stay identical to what the
    // legacy model produced.
    const legacyJson = JSON.stringify({
      schemaVersion: 3,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [
        {
          objects: [
            {
              id: 't1', type: 'tlc39', x: 0, y: 0, rotation: 0,
              props: { content: '123456,X', moduleWidth: 2, height: 40,
                       microPdfRowHeight: 3, microPdfRows: 6, rotation: 'N' },
            },
          ],
        },
      ],
    });
    const result = parseDesignFile(legacyJson);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const obj = result.value.pages[0]?.objects[0];
    const p = (obj as unknown as { props: Record<string, unknown> }).props;
    expect(p.microPdfModuleWidth).toBe(3);
    expect(p.microPdfRowHeight).toBe(6);
    expect(p.wideRatio).toBe(2);
    expect(p.microPdfRows).toBeUndefined();
    // The remap is slot-preserving on the wire: the legacy values re-emit
    // into the same ^BT positions.
    expect(ObjectRegistry.tlc39.toZPL(obj as never)).toContain('^BTN,2,2,40,3,6');
  });






  it('migrates a v2 single-bind variableId to a «name» content marker', () => {
    const v2Json = JSON.stringify({
      schemaVersion: 2,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      variables: [{ id: 'v1', name: 'sku', fnNumber: 1, defaultValue: 'X' }],
      pages: [
        {
          objects: [
            {
              id: 't',
              type: 'text',
              x: 10,
              y: 20,
              rotation: 0,
              variableId: 'v1',
              props: { content: 'X', fontHeight: 30, fontWidth: 0, rotation: 'N' },
            },
          ],
        },
      ],
    });
    const result = parseDesignFile(v2Json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const obj = result.value.pages[0]?.objects[0];
    const p = (obj as unknown as { props: Record<string, unknown> }).props;
    expect(p.content).toBe('«sku»');
    expect((obj as unknown as { variableId?: unknown }).variableId).toBeUndefined();
  });

  it('rejects an unknown schemaVersion as invalid_schema', () => {
    const futureJson = JSON.stringify({
      schemaVersion: 999,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [{ objects: SAMPLE_OBJECTS }],
    });
    const result = parseDesignFile(futureJson);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('invalid_schema');
    expect(result.issues).toEqual([expect.stringMatching(/^schemaVersion: .*3.*4.*5.*6/)]);
  });

  // A main-era v3 save predates the persisted ^JM fields; it loads through the
  // legacy reconstruction, which reads the head density from the overlay bytes.
  it('loads a v3 file and reconstructs its ^JM density from the overlay', () => {
    const v3 = importZplText('^XA^JMB^FO10,10^A0N,30,30^FDa^FS^XZ', 8);
    const legacyPages = v3.pages.map((p) => {
      const overlay = p.overlay ? { ...p.overlay } : undefined;
      if (overlay) delete overlay.head;
      return { objects: p.objects, overlay };
    });
    const json = JSON.stringify({
      schemaVersion: 3,
      label: { widthMm: 100, heightMm: 50, dpmm: 8 },
      pages: legacyPages,
    });
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.label.jmDensity).toBe('B');
    expect(result.value.pages[0]?.jmDensity).toBeUndefined();
    expect(result.value.pages[0]?.overlay?.head).toBeDefined();
  });

  it("keeps a page's stored format delivery through save and load", () => {
    const json = serializeDesign({ widthMm: 100, heightMm: 50, dpmm: 8 }, [{ objects: [], storedFormatPath: 'E:JOB.ZPL', storedFormatDelivery: 'setup' }], []);
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.pages[0]?.storedFormatDelivery).toBe('setup');
  });

  it("keeps a page's slot layout through save and load", () => {
    const label = { widthMm: 100, heightMm: 50, dpmm: 8 };
    const result = parseDesignFile(serializeDesign(label, [{ objects: [], storedFormatPath: 'E:JOB.ZPL', storedFormatSlots: 'forms' }, { objects: [], storedFormatPath: 'E:OLD.ZPL' }], []));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.pages[0]?.storedFormatSlots).toBe('forms');
    expect(result.value.pages[1]).not.toHaveProperty('storedFormatSlots');
  });

  it('refuses a slot layout outside the set', () => {
    const file = JSON.parse(serializeDesign({ widthMm: 100, heightMm: 50, dpmm: 8 }, [{ objects: [], storedFormatPath: 'E:JOB.ZPL' }], []));
    file.pages[0].storedFormatSlots = 'shared';
    expect(parseDesignFile(JSON.stringify(file)).ok).toBe(false);
  });

  it('loads a v3 file whose head carries ^JM and ^DF only in the overlay bytes', () => {
    const v3 = importZplText('^XA^JMB^DFE:OLD.ZPL^FS^FO10,10^A0N,30,30^FDa^FS^XZ', 8);
    const legacyPages = v3.pages.map((p) => {
      const overlay = p.overlay ? { ...p.overlay } : undefined;
      if (overlay) delete overlay.head;
      return { objects: p.objects, overlay };
    });
    const json = JSON.stringify({ schemaVersion: 3, label: { widthMm: 100, heightMm: 50, dpmm: 8 }, pages: legacyPages });
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.label.jmDensity).toBe('B');
    expect(result.value.pages[0]?.storedFormatPath).toBe('E:OLD.ZPL');
    expect(result.value.pages[0]).not.toHaveProperty('storedFormatSlots');
    expect(result.value.pages[0]?.overlay?.head?.dfSpans).toHaveLength(1);
  });

  // A v4 file already carries the density fields; it loads unchanged, the legacy
  // reconstruction sees the label density and skips.
  it('loads a v4 file and leaves its ^JM density untouched', () => {
    const json = JSON.stringify({
      schemaVersion: 4,
      label: { widthMm: 100, heightMm: 50, dpmm: 8, jmDensity: 'B' },
      pages: [{ objects: SAMPLE_OBJECTS, jmDensity: 'A' }],
    });
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.label.jmDensity).toBe('B');
    expect(result.value.pages[0]?.jmDensity).toBe('A');
  });

  it('v5 → v6 pins a bare printerFontName to E:, and leaves a v6 file alone', () => {
    const file = (schemaVersion: number) =>
      JSON.stringify({
        schemaVersion,
        label: { widthMm: 100, heightMm: 60, dpmm: 8 },
        pages: [{ objects: [{ id: 't', type: 'text', x: 0, y: 0, rotation: 0, props: { content: 'x', fontHeight: 30, fontWidth: 0, rotation: 'N', printerFontName: 'ARIAL.TTF' } }] }],
      });
    const read = (v: number) => {
      const r = parseDesignFile(file(v));
      if (!r.ok) throw new Error(r.error);
      return (r.value.pages[0]!.objects[0] as { props: { printerFontName?: string } }).props.printerFontName;
    };
    expect(read(5)).toBe('E:ARIAL.TTF');
    expect(read(3)).toBe('E:ARIAL.TTF');
    expect(read(6)).toBe('ARIAL.TTF');
    expect(parseDesignFile(file(2.5)).ok).toBe(false);
    // A leaf without props is a schema error, not a crash before the schema runs.
    const broken = JSON.stringify({ schemaVersion: 5, label: { widthMm: 100, heightMm: 60, dpmm: 8 }, pages: [{ objects: [{ id: 'x', type: 'text' }] }] });
    expect(parseDesignFile(broken).ok).toBe(false);
  });

  it('writes schemaVersion 6 on save', () => {
    const json = serializeDesign({ widthMm: 100, heightMm: 60, dpmm: 8 }, [{ objects: SAMPLE_OBJECTS }]);
    expect((JSON.parse(json) as { schemaVersion: number }).schemaVersion).toBe(6);
  });

  it('rejects valid JSON that is not an object instead of throwing', () => {
    for (const text of ['null', 'true', '"x"', '3']) {
      const r = parseDesignFile(text);
      expect(r.ok, text).toBe(false);
      if (!r.ok) expect(r.error, text).toBe('invalid_schema');
    }
  });

  it('returns parse_error for invalid JSON', () => {
    const result = parseDesignFile('not json {');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('parse_error');
  });

  it('returns invalid_schema for JSON that matches no shape', () => {
    const result = parseDesignFile('{"foo": "bar"}');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('invalid_schema');
  });

  it('names the bad child of a group, however many children are bad', () => {
    const child = (i: number) => ({ id: `c${i}`, type: 'text', x: 0, y: 0, rotation: 0 });
    const result = parseDesignFile(JSON.stringify({
      schemaVersion: 6,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [{ objects: [{ id: 'g', type: 'group', x: 0, y: 0, rotation: 0, children: [child(1), child(2), child(3)] }] }],
    }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues?.[0]).toMatch(/^pages\.0\.objects\.0\.children\.0\.props: /);
  });

  it('names the field a schema failure is about', () => {
    const result = parseDesignFile(JSON.stringify({
      schemaVersion: 6,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [{ objects: [] }],
      variables: [{ name: 'LOT', fnNumber: 1, defaultValue: '' }],
    }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toEqual([expect.stringMatching(/^variables\.0\.id: /)]);
  });

  it('roundtrips through serialize/parse without loss', () => {
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }, { objects: SAMPLE_OBJECTS }],
    );
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.pages).toHaveLength(2);
    expect(result.value.pages[0]?.objects).toHaveLength(1);
    expect(result.value.pages[1]?.objects).toHaveLength(1);
  });

  it('roundtrips a design containing nested groups without structural loss', () => {
    const designWithGroups: LabelObject[] = [
      SAMPLE_OBJECTS[0]!,
      {
        id: 'grp-outer',
        type: 'group',
        x: 0,
        y: 0,
        rotation: 0,
        name: 'Header',
        children: [
          {
            id: 'grp-inner',
            type: 'group',
            x: 0,
            y: 0,
            rotation: 0,
            children: [
              {
                id: 'obj-2',
                type: 'box',
                x: 5,
                y: 5,
                rotation: 0,
                props: { width: 20, height: 10, thickness: 1, filled: true, color: 'B', rounding: 0 },
              },
            ],
          } as LabelObject,
        ],
      } as LabelObject,
    ];
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: designWithGroups }],
    );
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.pages[0]?.objects).toEqual(designWithGroups);
  });

  it('opens an object whose top-level rotation is missing or mangled, as 0', () => {
    const text = JSON.stringify({
      schemaVersion: 6,
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [{ objects: [
        { id: 'a', type: 'text', x: 0, y: 0, props: { content: 'x', fontHeight: 30, fontWidth: 0, rotation: 'R' } },
        { id: 'b', type: 'text', x: 0, y: 0, rotation: 'N', props: { content: 'y', fontHeight: 30, fontWidth: 0, rotation: 'N' } },
      ] }],
    });
    const result = parseDesignFile(text);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.pages[0]?.objects.map((o) => o.rotation)).toEqual([0, 0]);
    expect((result.value.pages[0]?.objects[0] as { props: { rotation: string } }).props.rotation).toBe('R');
    expect(JSON.parse(serializeDesign(result.value.label, result.value.pages)).pages[0].objects[0].rotation).toBe(0);
  });

  it('rejects a leaf object that is missing its props', () => {
    const malformed = JSON.stringify({
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [
        {
          objects: [{ id: 'a', type: 'box', x: 0, y: 0, rotation: 0 }],
        },
      ],
    });
    const result = parseDesignFile(malformed);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('invalid_schema');
  });

  it('rejects a group object that is missing its children', () => {
    const malformed = JSON.stringify({
      label: { widthMm: 100, heightMm: 60, dpmm: 8 },
      pages: [
        {
          objects: [{ id: 'g', type: 'group', x: 0, y: 0, rotation: 0 }],
        },
      ],
    });
    const result = parseDesignFile(malformed);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('invalid_schema');
  });

  it('roundtrips variables when present', () => {
    const variables: Variable[] = [
      { id: 'v1', name: 'sku', fnNumber: 1, defaultValue: 'ABC' },
      { id: 'v2', name: 'qty', fnNumber: 2, defaultValue: '0', comment: 'Quantity' },
    ];
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }],
      variables,
    );
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.variables).toEqual(variables);
  });

  it('omits the variables key from JSON when empty (back-compat with older app versions)', () => {
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }],
      [],
    );
    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect(parsed).not.toHaveProperty('variables');
  });

  it('defaults to empty variables when the JSON lacks the field', () => {
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }],
    );
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.variables).toEqual([]);
  });

  it('roundtrips columnMapping when present', () => {
    const mapping = {
      bindings: { v1: 'SKU', v2: 'Quantity' },
      headerSnapshot: ['SKU', 'Quantity', 'Notes'],
    };
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }],
      [],
      mapping,
    );
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.columnMapping).toEqual(mapping);
  });

  it('omits columnMapping from JSON when null (back-compat)', () => {
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }],
      [],
      null,
    );
    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect(parsed).not.toHaveProperty('columnMapping');
  });

  it('defaults to null columnMapping when JSON lacks the field', () => {
    const json = serializeDesign(
      { widthMm: 100, heightMm: 60, dpmm: 8 },
      [{ objects: SAMPLE_OBJECTS }],
    );
    const result = parseDesignFile(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.columnMapping).toBeNull();
  });
});

describe("Code 128 mode", () => {
  const leaf = (mode: string): LabelObject =>
    ({
      id: "b", type: "code128", x: 0, y: 0, rotation: 0, positionType: "FO",
      props: { content: "1234", height: 100, moduleWidth: 2, printInterpretation: false, printInterpretationAbove: false, checkDigit: false, rotation: "N", mode },
    }) as unknown as LabelObject;
  const modeOf = (mode: string) => {
    const loaded = parseDesignFile(serializeDesign({ widthMm: 50, heightMm: 30, dpmm: 8 }, [{ objects: [leaf(mode)] }], []));
    if (!loaded.ok) throw new Error(loaded.error);
    return (loaded.value.pages[0]?.objects[0] as { props: { mode?: string } }).props.mode;
  };

  it("keeps A and drops N and D, which the design stores as the default and as gs1", () => {
    expect(modeOf("A")).toBe("A");
    expect(modeOf("N")).toBeUndefined();
    expect(modeOf("D")).toBeUndefined();
  });
});
