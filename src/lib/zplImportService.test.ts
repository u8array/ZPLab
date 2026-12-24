import { describe, it, expect } from 'vitest';
import { documentHasContent, importIntoDesign, importZplText, routeSetupCommands } from '@zplab/core/lib/zplImportService';
import { storedFormSlots } from '@zplab/core/lib/sourceApplyCarry';
import { ObjectRegistry, type LeafObject, type LeafType } from '@zplab/core/registry';
import { mergeSetupEntries } from '@zplab/core/lib/setupEntries';
import { generateSetupScript } from './zplSetupScript';
import { generateBatchZpl, generateMultiPageZPL, generateZPL } from '@zplab/core/lib/zplGenerator';
import { parseZPL } from '@zplab/core/lib/zplParser';
import { getAllLeaves, pageLabelConfig } from '@zplab/core/types/Group';
import { documentReplies } from '@zplab/core/lib/documentReplies';
import { hasFontBytes, loadFontBytesSync } from '@zplab/core/lib/fontCache';
import { describeFinding, formatReportAsText } from './importReport';
import { fallbackTranslations } from '../locales';
import { DOCUMENT_FINDING, replayRiskFindings, printerCommandFindings, resolveRoutedReport, commandsLostByRouting } from '@zplab/core/lib/importReport';
import { isSetupPath, printerProfileSchema, type PrinterProfile } from '@zplab/core/types/PrinterProfile';
import type { LabelConfig } from '@zplab/core/types/LabelConfig';

describe('importZplText - cross-block parser state (parser-owned pages)', () => {
  it('carries ^MU units across ^XA blocks (persistent per spec)', () => {
    const r = importZplText('^XA^MUI^XZ^XA^FO1,1^A0N,0.5,0.5^FDX^FS^XZ', 8);
    const obj = r.pages.at(-1)?.objects[0] as { x: number; props: { fontHeight: number } };
    expect(obj.x).toBe(203); // 1 inch at 203 dpi
    expect(obj.props.fontHeight).toBe(102);
  });

  it('resolves a ^CW font alias defined in an earlier block', () => {
    const r = importZplText('^XA^CWM,E:ARIAL.TTF^XZ^XA^FO10,10^AMN,30,0^FDHi^FS^XZ', 8);
    expect(r.report.partial).not.toContain('^AM');
  });

  it('splits blocks after a ~CC command-prefix change', () => {
    const r = importZplText('~CC!!XA!FO50,50!FDA!FS!XZ!XA!FO60,60!FDB!FS!XZ', 8);
    expect(r.pages).toHaveLength(2);
  });

  it('does not leak a dangling ^FH hex-decode into the next block', () => {
    const r = importZplText('^XA^FH^XZ^XA^FO10,10^A0N,30,30^FD_41^FS^XZ', 8);
    const obj = r.pages.at(-1)?.objects[0] as { props: { content: string } };
    expect(obj.props.content).toBe('_41');
  });

  it('does not leak dangling ^FB block defaults into the next block', () => {
    const r = importZplText('^XA^FB400,2^XZ^XA^FO10,10^A0N,30,30^FDx^FS^XZ', 8);
    const obj = r.pages.at(-1)?.objects[0] as { props: { blockWidth?: number } };
    expect(obj.props.blockWidth).toBeUndefined();
  });

  it('keeps block 0 config; a later block ^PQ does not leak', () => {
    const r = importZplText('^XA^FO10,10^A0N,30,30^FDx^FS^XZ^XA^PQ99^XZ', 8);
    expect(r.labelConfig.printQuantity).toBeUndefined();
  });

  it('keeps block 0 config; a later block ^PF/^PH/^PP does not leak (format-scoped)', () => {
    const r = importZplText(
      '^XA^FO10,10^A0N,30,30^FDa^FS^XZ^XA^PF200^PH^PP^FO10,10^A0N,30,30^FDb^FS^XZ',
      8,
    );
    expect(r.labelConfig.slewDotRows).toBeUndefined();
    expect(r.labelConfig.slewToHome).toBeUndefined();
    expect(r.labelConfig.programmablePause).toBeUndefined();
  });

  // A folded-back ^MCN would retain page one's bitmap INTO page two on
  // re-export, garbage the original stream never printed.
  it('keeps block 0 config; a later block ^MC does not leak', () => {
    const r = importZplText(
      '^XA^FO10,10^A0N,30,30^FDa^FS^XZ^XA^MCN^FO10,10^A0N,30,30^FDb^FS^XZ',
      8,
    );
    expect(r.labelConfig.mapClear).toBeUndefined();
  });

  it('accepts the ZPLLAB sidecar from a later block while no object was seen (settings-block re-export)', () => {
    const sc = '^FXZPLLAB:{"dpmm":12,"wMm":100,"hMm":50}^FS';
    const r = importZplText(`^XA^MMT^XZ^XA${sc}^PW1200^LL600^FO10,10^A0N,30,30^FDx^FS^XZ`, 8);
    expect(r.labelConfig.dpmm).toBe(12);
    expect(r.labelConfig.widthMm).toBe(100);
    expect(r.labelConfig.heightMm).toBe(50);
  });

  it('ignores a ZPLLAB sidecar after the first design object', () => {
    const sc = '^FXZPLLAB:{"dpmm":12,"wMm":100,"hMm":50}^FS';
    const r = importZplText(`^XA^FO10,10^A0N,30,30^FDx^FS${sc}^XZ`, 8);
    expect(r.labelConfig.dpmm).toBeUndefined();
  });
});

describe('importZplText - replay-risk findings', () => {
  it('flags printer setup commands (run on the printer when exported/printed)', () => {
    const r = importZplText('^XA^KNFOO^FO10,10^A0N,30,30^FDx^FS^XZ', 8);
    expect(r.report.replayRisk).toContain('^KN');
    const finding = r.report.findings.find((f) => f.kind === 'replayRisk');
    expect(finding).toBeDefined();
    expect(describeFinding(finding!, fallbackTranslations.importReport).detail).toBe('^KN');
  });

  it('does not flag a label without setup commands', () => {
    const r = importZplText('^XA^FO10,10^A0N,30,30^FDx^FS^XZ', 8);
    expect(r.report.replayRisk).toEqual([]);
    expect(r.report.findings.some((f) => f.kind === 'replayRisk')).toBe(false);
  });

  it('dedupes a setup command repeated across pages', () => {
    const r = importZplText('^XA^STsome^XZ\n^XA^STmore^XZ', 8);
    expect(r.report.replayRisk).toEqual(['^ST']);
  });

  it('flags device-action commands (calibration/reset) as a distinct deviceAction kind', () => {
    const r = importZplText('^XA~JC~JR^FO10,10^A0N,30,30^FDx^FS^XZ', 8);
    // Not profile-backed: own kind, so routing never offers to "move" them.
    expect(r.report.deviceAction).toContain('~JC');
    expect(r.report.deviceAction).toContain('~JR');
    expect(r.report.replayRisk).toEqual([]);
  });

  it('does not flag design noops (^FM) or visible label settings (^MD/^PR)', () => {
    const r = importZplText('^XA^MD8^PR4^FM^FO10,10^A0N,30,30^FDx^FS^XZ', 8);
    expect(r.report.replayRisk).toEqual([]);
    expect(r.report.deviceAction).toEqual([]);
  });
});

describe('importZplText - partial-loss wording', () => {
  it('gives the QR loss its own wording, not the generic partial fallback', () => {
    const r = importZplText('^XA^FO10,10^BQN,2,4^FDHM,N12345^FS^XZ', 8);
    const finding = r.report.findings.find((f) => f.kind === 'partial' && f.command === '^BQ');
    expect(finding).toBeDefined();
    const { detail } = describeFinding(finding!, fallbackTranslations.importReport);
    expect(detail).toBe(fallbackTranslations.importReport.lossQrFdMode);
    expect(detail).not.toBe(fallbackTranslations.importReport.partialFallback);
  });

  it('gives the partial ^FN insert its own wording, not the generic fallback', () => {
    const r = importZplText('^XA^FN2^FDABCDEF^FS^FE#^FO10,10^A0N,30,0^FD#2,f,1,3#^FS^XZ', 8);
    const finding = r.report.findings.find((f) => f.kind === 'partial' && f.command === '^FE');
    expect(finding).toBeDefined();
    const { detail } = describeFinding(finding!, fallbackTranslations.importReport);
    expect(detail).toBe(fallbackTranslations.importReport.lossFnPartialInsert);
    expect(detail).not.toBe(fallbackTranslations.importReport.partialFallback);
  });

  it('gives the refused ^FN prompt its own wording', () => {
    const r = importZplText('^XA^FO10,10^A0N,30,30^FN1"Lot, number"^FDABC^FS^XZ', 8);
    const finding = r.report.findings.find((f) => f.kind === 'partial' && f.command === '^FN1');
    expect(finding).toBeDefined();
    const { detail } = describeFinding(finding!, fallbackTranslations.importReport);
    expect(detail).toBe(fallbackTranslations.importReport.lossFnPrompt);
    expect(detail).not.toBe(fallbackTranslations.importReport.partialFallback);
  });

  it('gives the second prompt of a slot its own wording', () => {
    const r = importZplText('^XA^FO10,10^A0N,30,30^FN1"Lot"^FDa^FS^FO10,60^A0N,30,30^FN1"Batch"^FDa^FS^XZ', 8);
    const finding = r.report.findings.find((f) => f.loss === 'fnPromptDiffers');
    expect(finding).toBeDefined();
    const { detail } = describeFinding(finding!, fallbackTranslations.importReport);
    expect(detail).toBe(fallbackTranslations.importReport.lossFnPromptDiffers);
  });
});

describe('importZplText - the ^FN prompt', () => {
  const field = (fn: string) => `^XA^PW800^LL1200^FO50,50^A0N,30,30${fn}^FDABC^FS^XZ`;
  const refused = (zpl: string) => importZplText(zpl, 8).report.findings.filter((f) => f.loss === 'fnPrompt');

  it('keeps the prompt on the variable', () => {
    const zpl = field('^FN1"Lot number"');
    expect(importZplText(zpl, 8).variables).toMatchObject([{ fnNumber: 1, defaultValue: 'ABC', prompt: 'Lot number' }]);
    expect(refused(zpl)).toEqual([]);
  });

  it('reads a prompt whose line wraps behind the closing quote', () => {
    const zpl = `^XA^FO50,50^A0N,30,30^FN1"Lot number"
      ^FDABC^FS^XZ`;
    expect(importZplText(zpl, 8).variables).toMatchObject([{ fnNumber: 1, prompt: 'Lot number' }]);
  });

  it('leaves the variable without the field where ^FN asks nothing', () => {
    for (const fn of ['^FN1', '^FN1""', '^FN1"  "']) {
      const zpl = field(fn);
      expect(importZplText(zpl, 8).variables[0], fn).not.toHaveProperty('prompt');
      expect(refused(zpl), fn).toEqual([]);
    }
  });

  it('reports a prompt the parameter cannot carry and keeps none', () => {
    for (const fn of ['^FN1"Lot, number"', '^FN1"Größe"', '^FN1"Weight 0 kg"', '^FN1"Lot']) {
      const zpl = field(fn);
      expect(importZplText(zpl, 8).variables[0], fn).toMatchObject({ fnNumber: 1, defaultValue: 'ABC' });
      expect(importZplText(zpl, 8).variables[0], fn).not.toHaveProperty('prompt');
      expect(refused(zpl), fn).toMatchObject([{ kind: 'partial', command: '^FN1', pageIndex: 0 }]);
    }
  });

  it('takes the prompt from a bare declaration the field only embeds', () => {
    const r = importZplText('^XA^FN2"Batch"^FS^FE#^FO10,10^A0N,30,0^FD#2#^FS^XZ', 8);
    expect(r.variables).toMatchObject([{ fnNumber: 2, prompt: 'Batch' }]);
  });

  it('takes the prompt from a declaration behind the embed that names the slot', () => {
    const r = importZplText('^XA^FE#^FO10,10^A0N,30,0^FD#2#^FS^FN2"Batch"^FS^XZ', 8);
    expect(r.variables).toMatchObject([{ fnNumber: 2, prompt: 'Batch' }]);
  });

  const twice = (second: string) => `^XA^FO10,10^A0N,30,30^FN1"Lot"^FDa^FS^FO10,60^A0N,30,30^FN1${second}^FDa^FS^XZ`;
  const differing = (zpl: string) => importZplText(zpl, 8).report.findings.filter((f) => f.loss === 'fnPromptDiffers');

  it('keeps the first prompt where one format asks a slot twice, and reports the other', () => {
    const zpl = twice('"Batch"');
    expect(importZplText(zpl, 8).variables.map((v) => [v.fnNumber, v.prompt])).toEqual([[1, 'Lot']]);
    expect(differing(zpl)).toMatchObject([{ kind: 'partial', command: '^FN1', pageIndex: 0 }]);
  });

  it('reports nothing where the second field repeats the prompt or asks nothing', () => {
    for (const second of ['"Lot"', '', '""']) expect(differing(twice(second)), second).toEqual([]);
  });

  it('takes the prompt of a slot from its own ^FN where the stored format names none', () => {
    const r = importZplText('^XA^DFR:T.ZPL^FS^FO10,10^FN1^FDa^FS^XZ^XA^XFR:T.ZPL^FS^FN5"Qty"^FD3^FS^XZ', 8);
    expect(r.variables.map((v) => [v.fnNumber, v.prompt])).toEqual([[1, undefined], [5, 'Qty']]);
  });

  const stored = (prompt: string) => `^XA^DFR:A.ZPL^FS^FO10,10^A0N,30,30^FN1${prompt}^FS^XZ`;
  const recall = (prompt: string) => `^XA^XFR:A.ZPL^FS^FN1${prompt}^FDv^FS^XZ`;

  it("keeps the stored format's prompt where its recall asks the slot differently", () => {
    const zpl = stored('"Name"') + recall('"Other"');
    const r = importZplText(zpl, 8);
    expect(r.pages).toHaveLength(2);
    expect(r.variables.map((v) => [v.fnNumber, v.prompt])).toEqual([[1, 'Name']]);
    expect(r.report.findings.filter((f) => f.kind === 'fnRenumbered')).toEqual([]);
    expect(differing(zpl)).toMatchObject([{ kind: 'partial', command: '^FN1', pageIndex: 1 }]);
  });

  it('keeps a recall as its own page where only the recall asks the slot', () => {
    const r = importZplText(stored('') + recall('"Row"'), 8);
    expect(r.pages).toHaveLength(2);
    expect(r.variables.map((v) => [v.fnNumber, v.prompt])).toEqual([[1, 'Row']]);
  });

  it('folds a recall that repeats the stored prompt', () => {
    const zpl = stored('"Name"') + recall('"Name"');
    const r = importZplText(zpl, 8);
    expect(r.pages).toHaveLength(1);
    expect(r.variables.map((v) => v.prompt)).toEqual(['Name']);
    expect(differing(zpl)).toEqual([]);
  });

  it('splits a slot that two pages ask differently', () => {
    const r = importZplText('^XA^FO10,10^A0N,30,30^FN1"Lot"^FDa^FS^XZ^XA^FO10,10^A0N,30,30^FN1"Batch"^FDa^FS^XZ', 8);
    expect(r.variables.map((v) => [v.fnNumber, v.prompt])).toEqual([[1, 'Lot'], [2, 'Batch']]);
    expect(r.report.findings.some((f) => f.kind === 'fnRenumbered')).toBe(true);
  });

  it('shares a slot that only one page asks, and keeps that prompt', () => {
    const r = importZplText('^XA^FO10,10^A0N,30,30^FN1^FDa^FS^XZ^XA^FO10,10^A0N,30,30^FN1"Lot"^FDa^FS^XZ', 8);
    expect(r.variables.map((v) => [v.fnNumber, v.prompt])).toEqual([[1, 'Lot']]);
  });

  it('replays a stored format whose slot carries a prompt, and keeps the prompt', () => {
    const r = importZplText('^XA^DFR:T.ZPL^FS^FO10,10^A0N,30,30^FN1"Lot"^FS^XZ^XA^XFR:T.ZPL^FS^FN1^FDa^FS^XZ^XA^XFR:T.ZPL^FS^FN1^FDb^FS^XZ', 8);
    expect(r.batch?.dataset.rows).toEqual([['a'], ['b']]);
    expect(r.variables.map((v) => [v.fnNumber, v.prompt])).toEqual([[1, 'Lot']]);
  });

  it('reads rows and prompt from a batch export', () => {
    const first = importZplText('^XA^FO10,10^A0N,30,30^FN1"Lot"^FDa^FS^XZ', 8);
    const page = first.pages[0]!;
    const zpl = generateBatchZpl(pageLabelConfig({ widthMm: 50, heightMm: 30, dpmm: 8 }, page), page.objects, first.variables,
      { headers: ['lot'], rows: [['x'], ['y']] }, { bindings: { [first.variables[0]!.id]: 'lot' } });
    const r = importZplText(zpl, 8);
    expect(r.batch?.dataset.rows).toEqual([['x'], ['y']]);
    expect(r.variables.map((v) => [v.fnNumber, v.prompt])).toEqual([[1, 'Lot']]);
  });

  it('does not carry a prompt into the next format', () => {
    const r = importZplText('^XA^FO10,10^A0N,30,30^FN1"Lot"^FDa^FS^XZ^XA^FO10,10^A0N,30,30^FN1^FDb^FS^XZ', 8);
    expect(r.variables.map((v) => [v.fnNumber, v.prompt])).toEqual([[1, 'Lot'], [2, undefined]]);
  });
});

describe('importZplText - wrapper-less paste', () => {
  it('imports a bare body without ^XA/^XZ as a page', () => {
    const r = importZplText('^FO50,50^A0N,30,30^FDHello^FS', 8);
    expect(r.pages).toHaveLength(1);
    expect(r.pages[0]?.objects).toHaveLength(1);
    expect(r.pages[0]?.objects[0]?.type).toBe('text');
    expect(r.pages[0]?.overlay).toBeUndefined(); // re-export regenerates the wrapper
  });

  it('does not create a page for a fields-less preamble', () => {
    const r = importZplText('^CWA,E:FONT.TTF', 8);
    expect(r.pages).toHaveLength(0);
  });
});

describe('importZplText - single label', () => {
  it('returns one page with the parsed objects', () => {
    const zpl = '^XA^FO10,20^A0N,30,0^FDHello^FS^XZ';
    const result = importZplText(zpl, 8);
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]?.objects).toHaveLength(1);
  });

  it('attaches a consistent source-patch overlay to the page', () => {
    const zpl = '^XA^FO10,20^A0N,30,0^FDHello^FS^XZ';
    const result = importZplText(zpl, 8);
    const overlay = result.pages[0]?.overlay;
    expect(overlay).toBeDefined();
    // Segments rebuild the full block byte-for-byte.
    expect(overlay!.segments.map((s) => s.text).join('')).toBe(zpl);
    // The single field links to the one parsed object.
    const objId = result.pages[0]!.objects[0]!.id;
    expect(overlay!.segments.some((s) => s.kind === 'object' && s.objectId === objId)).toBe(true);
  });

});

describe('importZplText - driver dump (.prn)', () => {
  it("adopts the job block's persistent settings behind a settings-only block 0", () => {
    // Real ZDesigner anatomy: BOM, DLE control-prefix reset, binary junk,
    // settings block without ^PW/^LL, then the job block that has them.
    const dump =
      '\uFEFF\x10CT~~CD,~CC^~CT~\r\n\x1b##\x01\x00junk' +
      '^XA~JSN^LT0^MNW^JUS^XZ' +
      '^XA^MMT^PW831^LL406^LS0^FO50,50^GFA,8,8,1,FF00FF00FF00FF00^FS^PQ1^XZ';
    const r = importZplText(dump, 8);
    expect(r.labelConfig.widthMm).toBeCloseTo(831 / 8, 1);
    expect(r.labelConfig.heightMm).toBeCloseTo(406 / 8, 1);
    expect(r.labelConfig.mediaMode).toBe('T');
    expect(r.pages.some((p) => p.objects.some((o) => o.type === 'image'))).toBe(true);
  });
});

describe('importZplText - multi-label', () => {
  it('splits into one page per ^XA...^XZ block', () => {
    const zpl = [
      '^XA^FO10,20^A0N,30,0^FDOne^FS^XZ',
      '^XA^FO50,60^A0N,30,0^FDTwo^FS^XZ',
      '^XA^FO80,90^A0N,30,0^FDThree^FS^XZ',
    ].join('\n');
    const result = importZplText(zpl, 8);
    expect(result.pages).toHaveLength(3);
    expect(result.pages[0]?.objects).toHaveLength(1);
    expect(result.pages[1]?.objects).toHaveLength(1);
    expect(result.pages[2]?.objects).toHaveLength(1);
  });

  it('uses the first block\'s label dimensions', () => {
    const zpl = [
      '^XA^PW800^LL400^FDOne^FS^XZ',
      '^XA^PW400^LL200^FDTwo^FS^XZ',
    ].join('\n');
    const result = importZplText(zpl, 8);
    expect(result.labelConfig.widthMm).toBe(100); // 800 dots / 8 dpmm
    expect(result.labelConfig.heightMm).toBe(50);
  });

  it('discards content before the first ^XA', () => {
    const zpl = 'garbage text before\n^XA^FDOne^FS^XZ';
    const result = importZplText(zpl, 8);
    expect(result.pages).toHaveLength(1);
  });

  it('handles mixed-case ^XA delimiters', () => {
    const zpl = '^xa^FDone^FS^xz\n^XA^FDtwo^FS^XZ';
    const result = importZplText(zpl, 8);
    expect(result.pages).toHaveLength(2);
  });

  it('flags and rejects a stream whose later block diverges in ^JM density', () => {
    const zpl = [
      '^XA^FO10,10^A0N,30,30^FDx^FS^XZ',
      '^XA^JMB^FO10,10^A0N,30,30^FDy^FS^XZ',
    ].join('\n');
    const result = importZplText(zpl, 8);
    expect(result.mixedPageGeometry).toBe(true);
    expect(result.report.findings).toContainEqual({ kind: 'mixedPageGeometry', command: '^JM', pageIndex: 1, cause: 'jm' });
    const finding = result.report.findings.find((f) => f.command === '^JM');
    expect(describeFinding(finding!, fallbackTranslations.importReport).title).toBe(
      'Density mode differs between blocks: later pages keep their own mode, but only the first is editable',
    );
  });

  it('lets a settings-only block 0 inherit a later block ^JM (no divergence)', () => {
    const zpl = ['^XA^MNY^XZ', '^XA^JMB^FO10,10^A0N,30,30^FDy^FS^XZ'].join('\n');
    const result = importZplText(zpl, 8);
    expect(result.mixedPageGeometry).toBe(false);
    expect(result.report.findings.some((f) => f.command === '^JM')).toBe(false);
    expect(result.labelConfig.jmDensity).toBe('B');
  });

  it('anchors on the first object block, not on a settings-only lead block', () => {
    const zpl = [
      '^XA^MNY^XZ',
      '^XA^FO10,10^GB50,50,2^FS^XZ',
      '^XA^JMB^FO10,10^GB50,50,2^FS^XZ',
    ].join('\n');
    const result = importZplText(zpl, 8);
    expect(result.labelConfig.jmDensity).toBeUndefined();
    expect(result.mixedPageGeometry).toBe(true);
    expect(result.report.findings).toContainEqual({ kind: 'mixedPageGeometry', command: '^JM', pageIndex: 2, cause: 'jm' });
  });

  it('treats a later ^JMA block as full density (no divergence from an unset first block)', () => {
    const zpl = [
      '^XA^FO10,10^A0N,30,30^FDx^FS^XZ',
      '^XA^JMA^FO10,10^A0N,30,30^FDy^FS^XZ',
    ].join('\n');
    const result = importZplText(zpl, 8);
    expect(result.mixedPageGeometry).toBe(false);
    expect(result.report.findings.some((f) => f.command === '^JM')).toBe(false);
  });
});

describe('importZplText - empty / malformed', () => {
  it('returns no pages when no ^XA is present', () => {
    const result = importZplText('not zpl at all', 8);
    expect(result.pages).toHaveLength(0);
  });

  it('returns an empty findings list with empty buckets', () => {
    const result = importZplText('not zpl at all', 8);
    expect(result.report.findings).toEqual([]);
    expect(result.report.partial).toEqual([]);
  });
});

describe('importZplText: findings.pageIndex', () => {
  it('stamps page 0 on findings from the first block', () => {
    const zpl = '^XA^FO0,0^A@N,30,0,E:A.TTF^FDx^FS^XZ';
    const { report } = importZplText(zpl, 8);
    const partial = report.findings.filter((f) => f.kind === 'partial');
    expect(partial).toHaveLength(1);
    expect(partial[0]?.pageIndex).toBe(0);
  });

  it('stamps the correct page index across multiple blocks', () => {
    // Page 0: clean. Page 1: ^A@ partial. Page 2: ^LF browser-limit + ^XX unknown.
    const zpl = [
      '^XA^FO0,0^A0N,30,0^FDclean^FS^XZ',
      '^XA^FO0,0^A@N,30,0,E:A.TTF^FDfont^FS^XZ',
      '^XA^LF^XX99^XZ',
    ].join('\n');
    const { report } = importZplText(zpl, 8);
    const byPage = (idx: number) =>
      report.findings.filter((f) => f.pageIndex === idx).map((f) => f.kind);
    expect(byPage(0)).toEqual([]);
    expect(byPage(1)).toContain('partial');
    expect(byPage(2)).toContain('browserLimit');
    expect(byPage(2)).toContain('unknown');
  });

  it('per-page partial dedup is preserved (one partial per page even with two ^A@)', () => {
    // Inside page 1, ^A@ appears twice but is deduped per-block.
    const zpl = [
      '^XA^FO0,0^A0N,30,0^FDclean^FS^XZ',
      '^XA^FO0,0^A@N,30,0,E:A.TTF^FDa^FS^FO0,50^A@N,30,0,E:B.TTF^FDb^FS^XZ',
    ].join('\n');
    const { report } = importZplText(zpl, 8);
    const onPage1 = report.findings.filter(
      (f) => f.kind === 'partial' && f.pageIndex === 1,
    );
    expect(onPage1).toHaveLength(1);
    expect(onPage1[0]?.command).toBe('^A@');
  });

  it('folds printerProfile across multiple ^XA blocks (last-write-wins per key, non-overlapping preserved)', () => {
    // Block 1 sets reprintAfterError=N + setRealtimeClock; block 2 overrides
    // reprintAfterError. Both must survive: per-key last-write accumulation,
    // not last-block-wins.
    const zpl = [
      '^XA^JZN^ST05,20,2026,12,00,00^XZ',
      '^XA^JZY^XZ',
    ].join('\n');
    const { printerProfile } = importZplText(zpl, 8);
    expect(printerProfile.reprintAfterError).toBe('Y');
    expect(printerProfile.setRealtimeClock).toBeDefined();
  });
});

describe('importZplText - ~DY font scope (setup vs design)', () => {
  // Hex for bytes [01,02,03,04]; loadFontBytesSync caches without
  // validating, so any byte string decodes through the parser.
  const HEX = '01020304';

  it('routes a setup ~DY (no ^CW) before ^XA into printerProfile.setupFonts', () => {
    const zpl = `~DYE:SETUP,A,T,4,,${HEX}\n^XA^JZY^XZ`;
    const { printerProfile, pages } = importZplText(zpl, 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:SETUP.TTF' }]);
    // The ^XA block still yields its (object-less) page.
    expect(pages).toHaveLength(1);
  });

  it('keeps the block objects while routing the preamble font to setupFonts', () => {
    const zpl =
      `~DYE:SETUP,A,T,4,,${HEX}\n` +
      `^XA^FO10,10^A0N,20,0^FDhi^FS^XZ`;
    const { printerProfile, pages } = importZplText(zpl, 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:SETUP.TTF' }]);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.objects).toHaveLength(1);
  });

  it('parses a fonts-only stream with no ^XA: setupFonts set, no page', () => {
    const zpl = `~DYE:ONLY,A,T,4,,${HEX}`;
    const { printerProfile, pages } = importZplText(zpl, 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:ONLY.TTF' }]);
    expect(pages).toHaveLength(0);
  });

  it('routes a design ~DY claimed by ^CW into customFonts, not setupFonts', () => {
    const zpl = `~DYE:DSGN,A,T,4,,${HEX}\n^XA^CWM,E:DSGN.TTF^XZ`;
    const { labelConfig, printerProfile } = importZplText(zpl, 8);
    expect(printerProfile.setupFonts).toBeUndefined();
    expect(labelConfig.customFonts).toEqual([
      expect.objectContaining({ alias: 'M', path: 'E:DSGN.TTF', embedInZpl: true }),
    ]);
  });

  it('routes a ~DG no design object recalls into printerProfile.setupGraphics with its bytes', () => {
    const zpl = `~DGR:LOGO.GRF,4,1,00FFFF00\n^XA^FO0,0^GB10,10,1^FS^XZ`;
    const { printerProfile, pages } = importZplText(zpl, 8);
    expect(printerProfile.setupGraphics).toEqual([{ path: 'R:LOGO.GRF', gfa: '^GFA,4,4,1,00FFFF00' }]);
    expect(pages[0]?.objects).toHaveLength(1);
  });

  it('keeps a ~DG a design object recalls out of setupGraphics, and drops one the stream deletes', () => {
    const recalled = importZplText(`~DGR:LOGO.GRF,4,1,00FFFF00\n^XA^FO0,0^XGR:LOGO.GRF,1,1^FS^XZ`, 8);
    expect(recalled.printerProfile.setupGraphics).toBeUndefined();
    const deleted = importZplText(`~DGR:LOGO.GRF,4,1,00FFFF00\n^XA^IDR:LOGO.GRF^FS^XZ`, 8);
    expect(deleted.printerProfile.setupGraphics).toBeUndefined();
  });

  it('routes an upload that only an earlier recall names into the profile, since the label ships nothing for it', () => {
    const { printerProfile, pages } = importZplText(`^XA^FO0,0^XGR:LOGO.GRF,1,1^FS^XZ\n~DGR:LOGO.GRF,4,1,00FFFF00`, 8);
    expect(printerProfile.setupGraphics).toEqual([{ path: 'R:LOGO.GRF', gfa: '^GFA,4,4,1,00FFFF00' }]);
    expect(pages[0]?.objects).toHaveLength(1);
  });

  it('routes a later upload under a path the label ships with other bytes into the profile', () => {
    const zpl = `~DGR:LOGO.GRF,4,1,00FFFF00\n^XA^FO0,0^XGR:LOGO.GRF,1,1^FS^XZ\n~DGR:LOGO.GRF,4,1,FF0000FF`;
    const { printerProfile, pages } = importZplText(zpl, 8);
    expect(printerProfile.setupGraphics).toEqual([{ path: 'R:LOGO.GRF', gfa: '^GFA,4,4,1,FF0000FF' }]);
    expect(pages[0]?.objects).toHaveLength(1);
  });

  it('reports an unclaimed upload the profile cannot keep instead of handing it on', () => {
    const big = `~DGR:BIG.GRF,600000,100,${'F'.repeat(1_200_000)}`;
    const zpl = `${big}\n^XA^FO0,0^GB10,10,1^FS^XZ`;
    const { printerProfile, report } = importZplText(zpl, 8);
    expect(printerProfile.setupGraphics).toBeUndefined();
    expect(printerProfileSchema.safeParse(printerProfile).success).toBe(true);
    const finding = report.findings.find((f) => f.loss === 'oversizeUpload');
    expect(finding).toMatchObject({ kind: 'partial', command: '~DG' });
    expect(describeFinding(finding!, fallbackTranslations.importReport).detail).toContain('printer profile');
    const only = importZplText(big, 8);
    expect(only.pages).toHaveLength(0);
    expect(resolveRoutedReport(only.report, []).findings.map((f) => f.loss)).toEqual(['oversizeUpload']);
  });

  it('lists the uploads the profile kept in the copied report', () => {
    const { report } = importZplText('^XA^FO0,0^GB10,10,1^FS^XZ', 8);
    const text = formatReportAsText({ objectCount: 1, report, profileUploads: { fonts: 1, graphics: 1 } }, fallbackTranslations.importReport);
    expect(text).toContain('Uploads kept in the printer profile: 2');
  });

  it('lists the settings the profile kept in the copied report', () => {
    const { report } = importZplText('^XA^KNP1^XZ', 8);
    const text = formatReportAsText({ objectCount: 0, report, profileSettings: 1 }, fallbackTranslations.importReport);
    expect(text).toContain('Printer settings kept in the profile: 1');
  });

  it('keeps both uploads of one file name on two drives, as the printer does', () => {
    const { printerProfile, report } = importZplText('~DYE:SAME,A,T,4,,0001FFAB\n~DYR:SAME,A,T,4,,0001FFAC\n^XA^FO0,0^GB10,10,1^FS^XZ', 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:SAME.TTF' }, { path: 'R:SAME.TTF' }]);
    expect(report.findings.filter((f) => f.command === '~DY')).toHaveLength(0);
  });

  it('keeps an alias bound to its own drive when another drive receives the same name', () => {
    const zpl = '~DYE:SAME,A,T,4,,0001FFAB\n^XA^CWM,E:SAME.TTF^FO0,0^AMN,30,30^FDX^FS^XZ\n~DYR:SAME,A,T,4,,0001FFAC';
    const { labelConfig, printerProfile } = importZplText(zpl, 8);
    expect(labelConfig.customFonts?.find((m) => m.alias === 'M')?.embedInZpl).toBe(true);
    expect(printerProfile.setupFonts).toEqual([{ path: 'R:SAME.TTF' }]);
  });

  it('keeps the bytes of a font the design still names when the stream deletes it', () => {
    const zpl = '~DYR:DEL,A,T,4,,0001FFAB\n^XA^CWM,R:DEL.TTF^FO0,0^AMN,30,30^FDX^FS^IDR:DEL.TTF^FS^XZ';
    const { labelConfig, printerProfile, report } = importZplText(zpl, 8);
    // Earlier fields printed with these bytes, so the regenerated label has to carry them.
    const label = generateZPL({ ...labelConfig, widthMm: 50, heightMm: 30, dpmm: 8 }, []);
    expect(label).toContain('~DYR:DEL.TTF,A,T,4,,0001FFAB');
    expect(label).toContain('^CWM,R:DEL.TTF');
    expect(printerProfile.setupFonts).toBeUndefined();
    expect(report.findings.some((f) => f.kind === 'deviceAction' && f.command.startsWith('^ID'))).toBe(true);
  });

  it('drops a font deleted before anything named it, and one whose alias moved on', () => {
    const never = importZplText('~DYE:GONE,A,T,4,,0001FFAB\n^XA^IDE:GONE.TTF^FS^CWM,E:GONE.TTF^FO0,0^AMN,30,30^FDX^FS^XZ', 8);
    expect(never.printerProfile.setupFonts).toBeUndefined();
    expect(never.labelConfig.customFonts?.find((m) => m.alias === 'M')?.embedInZpl).toBeUndefined();
    // The alias is restated, so by the end of the stream nothing names the deleted file.
    const moved = importZplText('~DYE:AA,A,T,4,,0001FFAB\n^XA^CWM,E:AA.TTF^FO0,0^AMN,30,30^FDX^FS^IDE:AA.TTF^FS^CWM,E:BB.TTF^XZ', 8);
    expect(moved.printerProfile.setupFonts).toBeUndefined();
  });

  it('drops a font deleted before the page that names it, as no field ever printed with those bytes', () => {
    const zpl = '~DYE:LATE,A,T,4,,0001FFAB\n^XA^IDE:LATE.TTF^FS^XZ\n^XA^CWM,E:LATE.TTF^FO0,0^AMN,30,30^FDX^FS^XZ';
    const { labelConfig, printerProfile } = importZplText(zpl, 8);
    expect(labelConfig.customFonts?.find((m) => m.alias === 'M')?.embedInZpl).toBeUndefined();
    expect(printerProfile.setupFonts).toBeUndefined();
  });

  it('keeps only the named upload when a wildcard delete sweeps several', () => {
    const zpl = '~DYE:KEPT,A,T,4,,0001FFAB\n~DYE:SWEPT,A,T,4,,0001FFAC\n^XA^CWM,E:KEPT.TTF^FO0,0^AMN,30,30^FDX^FS^IDE:*.*^FS^XZ';
    const { labelConfig, printerProfile } = importZplText(zpl, 8);
    expect(labelConfig.customFonts?.find((m) => m.alias === 'M')?.embedInZpl).toBe(true);
    expect(printerProfile.setupFonts).toBeUndefined();
  });

  it('keeps a bare field reference bare, it already means R: to the printer', () => {
    const { printerProfile, pages, labelConfig } = importZplText('~DYR:DIR,A,T,4,,0001FFAB\n^XA^FO0,0^A@N,30,30,DIR.TTF^FDX^FS^XZ', 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'R:DIR.TTF' }]);
    expect(generateZPL({ ...labelConfig, widthMm: 50, heightMm: 30, dpmm: 8 }, pages[0]!.objects)).toContain('^A@N,30,30,DIR.TTF');
  });

  it('keeps a deleted font only while the finished design carries the reference', () => {
    // The field yields no object, so nothing in the design names the file once the pass is over.
    const zpl = '~DYR:GH,A,T,4,,0001FFAB\n^XA^FO0,0^A@N,30,30,R:GH.TTF^FS^IDR:GH.TTF^FS^XZ';
    const { printerProfile } = importZplText(zpl, 8);
    expect(printerProfile.setupFonts).toBeUndefined();
  });

  it('keeps the drive a direct font reference named, so the profile and the label agree', () => {
    const { printerProfile, pages, labelConfig } = importZplText('~DYR:DIR,A,T,4,,0001FFAB\n^XA^FO0,0^A@N,30,30,R:DIR.TTF^FDX^FS^XZ', 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'R:DIR.TTF' }]);
    expect(generateZPL({ ...labelConfig, widthMm: 50, heightMm: 30, dpmm: 8 }, pages[0]!.objects)).toContain('^A@N,30,30,R:DIR.TTF');
  });

  it('provisions a deleted font only a field names, since no alias can ship it', () => {
    const zpl = '~DYR:DIR,A,T,4,,0001FFAB\n^XA^FO0,0^A@N,30,30,R:DIR.TTF^FDX^FS^IDR:DIR.TTF^FS^XZ';
    const { printerProfile } = importZplText(zpl, 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'R:DIR.TTF' }]);
  });

  it('reports no collision when the design let go of the deleted font before the stream ended', () => {
    const zpl = '~DYR:CC,A,T,4,,0001FFAB\n^XA^CWM,R:CC.TTF^FO0,0^AMN,30,30^FDX^FS^IDR:CC.TTF^FS^CWM,E:BB.TTF^XZ\n~DYE:CC,A,T,4,,0001FFAC';
    const { report, printerProfile } = importZplText(zpl, 8);
    expect(report.findings.filter((f) => f.command === '~DY')).toHaveLength(0);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:CC.TTF' }]);
  });

  it('keeps a deleted but still named font next to a later upload of the same name on another drive', () => {
    const zpl = '~DYR:CC,A,T,4,,0001FFAB\n^XA^CWM,R:CC.TTF^FO0,0^AMN,30,30^FDX^FS^IDR:CC.TTF^FS^XZ\n~DYE:CC,A,T,4,,0001FFAC';
    const { labelConfig, printerProfile } = importZplText(zpl, 8);
    expect(labelConfig.customFonts?.find((m) => m.alias === 'M')?.embedInZpl).toBe(true);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:CC.TTF' }]);
  });

  it('reports a replacement after a ^ID deleted the file, since the design still names it', () => {
    const zpl = '~DYE:SAME,A,T,4,,0001FFAB\n^XA^CWM,E:SAME.TTF^FO0,0^AMN,30,30^FDX^FS^XZ\n^XA^IDE:SAME.TTF^FS^XZ\n~DYE:SAME,A,T,4,,0001FFAC';
    const { report } = importZplText(zpl, 8);
    expect(report.findings.filter((f) => f.loss === 'fontVersionReplaced')).toHaveLength(1);
  });

  it('keeps the later version when a font path is uploaded twice, and says so', () => {
    const zpl = '~DYE:SAME,A,T,4,,0001FFAB\n^XA^CWM,E:SAME.TTF^FO0,0^AMN,30,30^FDX^FS^XZ\n~DYE:SAME,A,T,4,,0001FFAC';
    const { labelConfig, printerProfile, report } = importZplText(zpl, 8);
    // The label stays self-contained; only the model cannot hold both versions.
    expect(labelConfig.customFonts).toContainEqual(expect.objectContaining({ alias: 'M', path: 'E:SAME.TTF', embedInZpl: true }));
    expect(generateZPL({ ...labelConfig, widthMm: 50, heightMm: 30, dpmm: 8 }, [])).toContain('~DYE:SAME.TTF,A,T,4,,0001FFAC');
    expect(printerProfile.setupFonts).toBeUndefined();
    expect(report.findings.filter((f) => f.loss === 'fontVersionReplaced')).toHaveLength(1);
  });

  it('reads the earlier bytes from this stream, not from whatever the font cache held', () => {
    loadFontBytesSync(new Uint8Array([9, 9, 9, 9]), 'STALE.TTF');
    const { labelConfig, report } = importZplText('^XA^CWM,E:STALE.TTF^FO0,0^AMN,30,30^FDX^FS^XZ\n~DYE:STALE,A,T,4,,0001FFAB', 8);
    expect(labelConfig.customFonts).toContainEqual(expect.objectContaining({ alias: 'M', embedInZpl: true }));
    expect(report.findings.filter((f) => f.loss === 'fontVersionReplaced')).toHaveLength(0);
  });

  it('binds a bare alias to the R: upload only, whatever else carries the name', () => {
    const zpl = '~DYE:SAME,A,T,4,,0001FFAB\n^XA^CWM,SAME.TTF^FO0,0^AMN,30,30^FDX^FS^XZ\n~DYR:SAME,A,T,4,,0001FFAC';
    const { labelConfig, printerProfile } = importZplText(zpl, 8);
    expect(labelConfig.customFonts).toContainEqual(expect.objectContaining({ alias: 'M', path: 'SAME.TTF', embedInZpl: true }));
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:SAME.TTF' }]);
  });

  it('says nothing when the replacement lands before anything resolved the path', () => {
    const zpl = '~DYE:SAME,A,T,4,,0001FFAB\n~DYE:SAME,A,T,4,,0001FFAC\n^XA^CWM,E:SAME.TTF^FO0,0^AMN,30,30^FDX^FS^XZ';
    const { labelConfig, report } = importZplText(zpl, 8);
    expect(labelConfig.customFonts).toContainEqual(expect.objectContaining({ alias: 'M', embedInZpl: true }));
    expect(report.findings.filter((f) => f.loss === 'fontVersionReplaced')).toHaveLength(0);
  });

  it('says nothing when the same bytes are uploaded again', () => {
    const zpl = '~DYE:SAME,A,T,4,,0001FFAB\n^XA^CWM,E:SAME.TTF^FO0,0^AMN,30,30^FDX^FS^XZ\n~DYE:SAME,A,T,4,,0001FFAB';
    const { report } = importZplText(zpl, 8);
    expect(report.findings.filter((f) => f.loss === 'fontVersionReplaced')).toHaveLength(0);
  });

  it('leaves an upload the label embeds out of the profile, so it never ships twice', () => {
    const { printerProfile, labelConfig } = importZplText('~DYE:ONE,A,T,4,,0001FFAB\n^XA^CWM,E:ONE.TTF^FO0,0^AMN,30,30^FDX^FS^XZ', 8);
    expect(labelConfig.customFonts).toContainEqual(expect.objectContaining({ embedInZpl: true }));
    expect(printerProfile.setupFonts).toBeUndefined();
  });

  it('keeps the first bytes pinned when the second upload is refused', () => {
    const zpl = '~DYE:SAME,A,T,4,,0001FFAB\n^XA^CWM,E:SAME.TTF^FO0,0^AMN,30,30^FDX^FS^XZ\n~DYE:SAME,A,T,4,,ZZZZ';
    const { labelConfig, report } = importZplText(zpl, 8);
    expect(generateZPL({ ...labelConfig, widthMm: 50, heightMm: 30, dpmm: 8 }, [])).toContain('~DYE:SAME.TTF,A,T,4,,0001FFAB');
    expect(report.findings.filter((f) => f.loss === 'fontVersionReplaced')).toHaveLength(0);
  });

  it('keeps the path the stream named, and still finds the bytes the cache used to sanitize', () => {
    const { printerProfile } = importZplText('~DYE:MY-FONT.TTF,A,T,4,,0001FFAB\n^XA^FO0,0^GB10,10,1^FS^XZ', 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:MY-FONT.TTF' }]);
    expect(generateSetupScript({ ...printerProfile })).toContain('~DYE:MY-FONT.TTF,A,T,4,,0001FFAB');
  });

  it('lets an alias claim an upload whose name carries a character outside the 8.3 set', () => {
    const { labelConfig, printerProfile } = importZplText('~DYE:MY-FONT.TTF,A,T,4,,0001FFAB\n^XA^CWM,E:MY-FONT.TTF^FO0,0^AMN,30,30^FDX^FS^XZ', 8);
    expect(labelConfig.customFonts).toContainEqual(expect.objectContaining({ alias: 'M', path: 'E:MY-FONT.TTF', embedInZpl: true }));
    expect(printerProfile.setupFonts).toBeUndefined();
    const label = generateZPL({ ...labelConfig, widthMm: 50, heightMm: 30, dpmm: 8 }, []);
    expect(label).toContain('~DYE:MY-FONT.TTF,A,T,4,,0001FFAB');
    expect(label).toContain('^CWM,E:MY-FONT.TTF');
  });

  it('deletes an upload by the exact path the stream named', () => {
    const { printerProfile } = importZplText('~DYE:MY-FONT.TTF,A,T,4,,0001FFAB\n^XA^IDE:MY-FONT.TTF^FS^XZ', 8);
    expect(printerProfile.setupFonts).toBeUndefined();
  });

  it('does not let an alias claim an upload that used to fold onto the same cache row', () => {
    const { labelConfig, printerProfile } = importZplText('~DYE:MY_FONT.TTF,A,T,4,,0001FFAB\n^XA^CWM,MY-FONT.TTF^FO0,0^AMN,30,30^FDX^FS^XZ', 8);
    expect(labelConfig.customFonts?.find((m) => m.alias === 'M')?.embedInZpl).toBeUndefined();
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:MY_FONT.TTF' }]);
  });

  it('keeps an upload whose name carries a second colon, which the cache used to file elsewhere', () => {
    const { printerProfile } = importZplText('~DYE:AB:CD.TTF,A,T,4,,0001FFAB\n^XA^FO0,0^GB10,10,1^FS^XZ', 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:AB:CD.TTF' }]);
  });

  it('keeps two uploads whose names differ only in a character the cache used to fold away', () => {
    const { printerProfile, report } = importZplText('~DYE:MY-FONT.TTF,A,T,4,,0001FFAB\n~DYE:MY_FONT.TTF,A,T,4,,0001FFAC\n^XA^FO0,0^GB10,10,1^FS^XZ', 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:MY-FONT.TTF' }, { path: 'E:MY_FONT.TTF' }]);
    expect(report.findings.filter((f) => f.command === '~DY')).toHaveLength(0);
  });

  it('binds a bare alias to a bare upload and ships it as written, both mean R:', () => {
    const { labelConfig } = importZplText('~DYOLD,A,T,4,,0001FFAB\n^XA^CWM,OLD.TTF^FO0,0^AMN,30,30^FDX^FS^XZ', 8);
    expect(labelConfig.customFonts).toContainEqual(expect.objectContaining({ alias: 'M', path: 'OLD.TTF', embedInZpl: true }));
    expect(generateZPL({ ...labelConfig, widthMm: 50, heightMm: 30, dpmm: 8 }, [])).toContain('~DYOLD.TTF,A,T,4,,0001FFAB');
  });

  it('leaves a bare alias unbound when the upload went to another drive, as the printer would', () => {
    const { labelConfig, printerProfile } = importZplText('~DYE:SAME,A,T,4,,0001FFAB\n^XA^CWM,SAME.TTF^FO0,0^AMN,30,30^FDX^FS^XZ', 8);
    expect(labelConfig.customFonts).toContainEqual(expect.objectContaining({ alias: 'M', path: 'SAME.TTF' }));
    expect(labelConfig.customFonts?.find((m) => m.alias === 'M')?.embedInZpl).toBeUndefined();
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:SAME.TTF' }]);
  });

  it('leaves a bitmap font alias unembedded and carries the upload as sent', () => {
    const { labelConfig, printerProfile, report } = importZplText('~DYE:OLD,A,B,4,,0001FFAB\n^XA^CWM,E:OLD.FNT^FO0,0^AMN,30,30^FDX^FS^XZ', 8);
    const alias = labelConfig.customFonts?.find((m) => m.alias === 'M');
    expect(alias?.path).toBe('E:OLD.FNT');
    expect(alias?.embedInZpl).toBeUndefined();
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:OLD.FNT', download: '~DYE:OLD.FNT,A,B,4,,0001FFAB' }]);
    expect(report.findings).toEqual([]);
  });

  it('names a bitmap font the way ^CW does, so a replacement the design saw is still reported', () => {
    const zpl = '~DYE:OLD,A,B,4,,0001FFAB\n^XA^CWM,E:OLD.FNT^FO0,0^AMN,30,30^FDX^FS^XZ\n~DYE:OLD,A,B,4,,0001FFAC';
    const { report } = importZplText(zpl, 8);
    expect(report.findings.filter((f) => f.loss === 'fontVersionReplaced')).toHaveLength(1);
  });

  it('binds the design fonts once, on the document config, with no page snapshot to disagree', () => {
    const r = parseZPL('~DYE:ONE,A,T,4,,0001FFAB\n^XA^CWM,E:ONE.TTF^FO0,0^AMN,30,30^FDX^FS^XZ', 8, { captureOverlay: true });
    expect(r.labelConfig.customFonts).toContainEqual(expect.objectContaining({ alias: 'M', embedInZpl: true }));
    expect(r.pages[0]?.labelConfig.customFonts).toBeUndefined();
  });

  it('refuses a setup path the profile schema would reject, instead of losing the whole profile', () => {
    const long = 'A'.repeat(200);
    const font = importZplText(`~DYE:${long},A,T,4,,0001FFAB\n^XA^KNMYPRN^XZ`, 8);
    expect(font.printerProfile.printerName).toBe('MYPRN');
    expect(font.printerProfile.setupFonts).toBeUndefined();
    expect(printerProfileSchema.safeParse(font.printerProfile).success).toBe(true);
    expect(font.report.findings.filter((f) => f.loss === 'unshippableFontName')).toHaveLength(1);
    const graphic = importZplText(`~DGR:${long}.GRF,4,1,00FFFF00\n^XA^KNMYPRN^XZ`, 8);
    expect(graphic.printerProfile.printerName).toBe('MYPRN');
    expect(graphic.printerProfile.setupGraphics).toBeUndefined();
    expect(graphic.report.findings.filter((f) => f.loss === 'unshippableGraphicName')).toHaveLength(1);
  });

  it('isSetupPath is the schema rule: 128 fits, 129 does not, a command char never', () => {
    expect(isSetupPath('E:' + 'A'.repeat(126))).toBe(true);
    expect(isSetupPath('E:' + 'A'.repeat(127))).toBe(false);
    expect(isSetupPath('E:A^B.TTF')).toBe(false);
  });

  it('carries a TrueType Extension upload through import and export under its own format code', () => {
    const zpl = '~DYE:BIG,A,E,4,,0001FFAB\n^XA^CWM,E:BIG.TTE^FO0,0^AMN,30,30^FDX^FS^XZ';
    const { labelConfig, printerProfile } = importZplText(zpl, 8);
    expect(labelConfig.customFonts).toContainEqual(expect.objectContaining({ alias: 'M', path: 'E:BIG.TTE', embedInZpl: true }));
    expect(printerProfile.setupFonts).toBeUndefined();
    expect(hasFontBytes('E:BIG.TTE')).toBe(true);
    const out = generateZPL({ ...labelConfig, widthMm: 50, heightMm: 30, dpmm: 8 }, []);
    expect(out).toContain('~DYE:BIG.TTE,A,E,4,,0001FFAB');
    expect(importZplText(out, 8).labelConfig.customFonts?.[0]?.embedInZpl).toBe(true);
    expect(generateSetupScript({ setupFonts: [{ path: 'E:BIG.TTE' }] } as PrinterProfile)).toContain('~DYE:BIG.TTE,A,E,');
  });

  it('lets a named extension win over the format code, since the stream references that name', () => {
    const { labelConfig } = importZplText('~DYE:MIX.TTF,A,E,4,,0001FFAB\n^XA^CWM,E:MIX.TTF^FO0,0^AMN,30,30^FDX^FS^XZ', 8);
    expect(labelConfig.customFonts?.[0]?.embedInZpl).toBe(true);
    expect(generateZPL({ ...labelConfig, widthMm: 50, heightMm: 30, dpmm: 8 }, [])).toContain('~DYE:MIX.TTF,A,T,');
  });

  it('trims the ~DY operand before naming the file, as ^A@ does', () => {
    const { printerProfile } = importZplText('~DYE:F ,A,T,4,,0001FFAB\n^XA^FO0,0^A@N,30,30,E:F.TTF^FDX^FS^XZ', 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:F.TTF' }]);
  });

  it('reports one row for two graphic uploads that hit the same refusal', () => {
    const big = (name: string) => `~DGR:${name}.GRF,600000,100,${'F'.repeat(1_200_000)}`;
    const { report } = importZplText(`${big('A')}\n${big('B')}\n^XA^FO0,0^GB10,10,1^FS^XZ`, 8);
    expect(report.findings.filter((f) => f.loss === 'oversizeUpload')).toHaveLength(1);
  });

  it('reports one row for three uploads that hit the same refusal, since the row names no file', () => {
    const big = (name: string) => `~DYE:${name},A,B,600000,,${'AB'.repeat(600000)}`;
    const { printerProfile, report } = importZplText(`${big('A')}\n${big('B')}\n${big('C')}\n^XA^FO0,0^GB10,10,1^FS^XZ`, 8);
    expect(printerProfile.setupFonts).toBeUndefined();
    expect(report.findings.filter((f) => f.loss === 'oversizeFontUpload')).toEqual([expect.objectContaining({ command: '~DY', pageIndex: DOCUMENT_FINDING })]);
    expect(describeFinding(report.findings[0] as never, fallbackTranslations.importReport).detail).toContain('font');
  });

  it('trusts the ~DY format code over the file name: bitmap bytes under X.TTF replay as bitmap, never as TrueType', () => {
    const { printerProfile, report } = importZplText('~DYE:X.TTF,A,B,4,,0001FFAB\n^XA^FO0,0^GB10,10,1^FS^XZ', 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:X.TTF', download: '~DYE:X.TTF,A,B,4,,0001FFAB' }]);
    expect(report.findings).toEqual([]);
    expect(hasFontBytes('E:X.TTF')).toBe(false);
  });

  it('reports a cached face the upload dropped under the same name', () => {
    loadFontBytesSync(new Uint8Array([0, 1, 0, 0]), 'R:DROP.TTF');
    const { report } = importZplText('~DYR:DROP.TTF,A,B,4,,0001FFAB\n^XA^FO0,0^GB10,10,1^FS^XZ', 8);
    expect(hasFontBytes('R:DROP.TTF')).toBe(false);
    expect(report.findings.map((f) => [f.command, f.loss])).toEqual([['~DY', 'cachedFaceDropped']]);
  });

  it('replays a TrueType upload under a name the cache cannot serve, instead of dropping it', () => {
    const { printerProfile, report } = importZplText('~DYE:FONT.V2,A,T,4,,0001FFAB\n^XA^CWM,E:FONT.V2^FO0,0^AMN,30,30^FDX^FS^XZ', 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:FONT.V2', download: '~DYE:FONT.V2,A,T,4,,0001FFAB' }]);
    expect(hasFontBytes('E:FONT.V2')).toBe(false);
    expect(report.findings).toEqual([]);
  });

  it('carries bitmap uploads spread over three preambles, one entry each', () => {
    const zpl = '~DYE:A,A,B,4,,0001FFAB\n^XA^XZ\n~DYE:B,A,B,4,,0001FFAC\n^XA^XZ\n~DYE:C,A,B,4,,0001FFAD\n^XA^FO0,0^GB10,10,1^FS^XZ';
    const { printerProfile } = importZplText(zpl, 8);
    expect(printerProfile.setupFonts?.map((f) => f.path)).toEqual(['E:A.FNT', 'E:B.FNT', 'E:C.FNT']);
  });

  it('puts a replayed upload into the setup script as sent, ahead of the block', () => {
    const { printerProfile } = importZplText('~DYE:OLD,A,B,4,,0001FFAB\n^XA^JUS^XZ', 8);
    expect(generateSetupScript(printerProfile as PrinterProfile)).toBe('~DYE:OLD.FNT,A,B,4,,0001FFAB\n^XA\n^JUS\n^XZ');
  });

  it('refuses an upload past the width cap at the decoder', () => {
    const { printerProfile, report } = importZplText(`~DGR:WIDE.GRF,4000,2000,${'F'.repeat(8000)}\n^XA^FO0,0^GB10,10,1^FS^XZ`, 8);
    expect(printerProfile.setupGraphics).toBeUndefined();
    expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'browserLimit' }));
    expect(report.findings.some((f) => f.loss === 'unshippableUpload')).toBe(false);
  });

  it('reports an unclaimed upload the profile refuses, and prints neither without a page', () => {
    const zpl = `~DGR:BIG.GRF,600000,100,${'F'.repeat(1_200_000)}\n^XA^FO0,0^GB10,10,1^FS^XZ\n^XA^FO0,0^GB10,10,1^FS^QQ1^XZ`;
    const { printerProfile, report, pages } = importZplText(zpl, 8);
    expect(printerProfile.setupGraphics).toBeUndefined();
    expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'partial', command: '~DG', loss: 'oversizeUpload' }));
    const text = formatReportAsText({ objectCount: pages.flatMap((p) => p.objects).length, report }, fallbackTranslations.importReport);
    const rows = text.split('\n').filter((line) => line.includes(':'));
    expect(rows.some((line) => line.startsWith('Page 2: '))).toBe(true);
    expect(rows.some((line) => line.startsWith('Page 0'))).toBe(false);
    expect(rows.some((line) => !line.startsWith('Page ') && line.includes('printer profile'))).toBe(true);
  });

  it('validates setupGraphics like the other setup-script paths', () => {
    expect(printerProfileSchema.safeParse({ setupGraphics: [{ path: 'R:LOGO.GRF', gfa: '^GFA,4,4,1,00FFFF00' }] }).success).toBe(true);
    expect(printerProfileSchema.safeParse({ setupGraphics: [{ path: 'R:LO^GO.GRF', gfa: '^GFA,4,4,1,00FFFF00' }] }).success).toBe(false);
    expect(printerProfileSchema.safeParse({ setupGraphics: [{ path: 'R:LOGO.GRF', gfa: '' }] }).success).toBe(false);
  });

  it('splits a mixed stream: ^CW-claimed is design, unclaimed is setup', () => {
    const zpl =
      `~DYE:DSGN,A,T,4,,${HEX}\n~DYE:SETUP,A,T,4,,${HEX}\n` +
      `^XA^CWM,E:DSGN.TTF^XZ`;
    const { labelConfig, printerProfile } = importZplText(zpl, 8);
    expect(labelConfig.customFonts?.map((m) => m.path)).toEqual(['E:DSGN.TTF']);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:SETUP.TTF' }]);
  });

  it('treats a case-mismatched ^CW path as the same design font', () => {
    const zpl = `~DYE:DSGN,A,T,4,,${HEX}\n^XA^CWM,e:dsgn.ttf^XZ`;
    const { printerProfile } = importZplText(zpl, 8);
    expect(printerProfile.setupFonts).toBeUndefined();
  });

  it('provisions a ^A@ direct-path upload, since the field names the file but ships nothing', () => {
    const zpl =
      `~DYE:DIRECT,A,T,4,,${HEX}\n` +
      `^XA^FO10,10^A@N,20,0,E:DIRECT.TTF^FDhi^FS^XZ`;
    const { printerProfile, pages } = importZplText(zpl, 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:DIRECT.TTF' }]);
    expect(pages[0]?.objects).toHaveLength(1);
  });

  it('provisions a drived upload a driveless ^A@ ref names, since the field ships nothing', () => {
    const zpl =
      `~DYE:FONT,A,T,4,,${HEX}\n` +
      `^XA^FO10,10^A@N,20,0,FONT.TTF^FDhi^FS^XZ`;
    const { printerProfile } = importZplText(zpl, 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:FONT.TTF' }]);
  });

  it('leaves a ^CW on another drive unbound, since distinct drives are distinct files', () => {
    const zpl = `~DYE:FONT,A,T,4,,${HEX}\n^XA^CWM,R:FONT.TTF^FO0,0^AMN,20,0^FDx^FS^XZ`;
    const { printerProfile, labelConfig } = importZplText(zpl, 8);
    expect(labelConfig.customFonts?.find((m) => m.alias === 'M')?.embedInZpl).toBeUndefined();
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:FONT.TTF' }]);
  });

  it('excludes a ^CW-claimed font even when the ^CW sits in a later block', () => {
    const zpl = [
      `~DYE:LATE,A,T,${HEX.length / 2},,${HEX}\n^XA^FO0,0^A0N,20,0^FDa^FS^XZ`,
      `^XA^CWM,E:LATE.TTF^XZ`,
    ].join('\n');
    const { printerProfile } = importZplText(zpl, 8);
    expect(printerProfile.setupFonts).toBeUndefined();
  });

  it('backfills embedInZpl on a ^CW alias only for the upload on its own drive', () => {
    const drived = importZplText(`~DYE:DSGN,A,T,4,,${HEX}
^XA^CWM,E:DSGN.TTF^XZ`, 8);
    expect(drived.printerProfile.setupFonts).toBeUndefined();
    expect(drived.labelConfig.customFonts).toEqual([
      expect.objectContaining({ alias: 'M', path: 'E:DSGN.TTF', embedInZpl: true }),
    ]);
    const bare = importZplText(`~DYE:DSGN,A,T,4,,${HEX}
^XA^CWM,DSGN.TTF^XZ`, 8);
    expect(bare.printerProfile.setupFonts).toEqual([{ path: 'E:DSGN.TTF' }]);
    expect(bare.labelConfig.customFonts?.[0]?.embedInZpl).toBeUndefined();
  });

  it('cross-block ^CW backfills embedInZpl from the preamble upload', () => {
    const zpl = [
      `~DYE:LATE,A,T,${HEX.length / 2},,${HEX}\n^XA^FO0,0^A0N,20,0^FDa^FS^XZ`,
      `^XA^CWM,E:LATE.TTF^XZ`,
    ].join('\n');
    const { labelConfig } = importZplText(zpl, 8);
    expect(labelConfig.customFonts).toEqual([
      { alias: 'M', path: 'E:LATE.TTF', embedInZpl: true },
    ]);
  });

  it('round-trips generateSetupScript setupFonts back into the profile', async () => {
    const { loadFontBytes } = await import('@zplab/core/lib/fontCache');
    await loadFontBytes(new Uint8Array([1, 2, 3, 4]), 'E:RTFONT.TTF');
    const script = generateSetupScript({
      setupFonts: [{ path: 'E:RTFONT.TTF' }],
    } as PrinterProfile);
    const { printerProfile } = importZplText(script, 8);
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:RTFONT.TTF' }]);
  });
});

describe('importZplText - cross-block variable merge (content markers)', () => {
  it('merges ^FN1 across blocks when the defaults agree', () => {
    const zpl =
      '^XA^FXField: GTIN^FO10,10^A0N,30,30^FN1^FDAlice^FS^XZ\n' +
      '^XA^FO10,10^A0N,30,30^FN1^FDAlice^FS^XZ';
    const r = importZplText(zpl, 8);
    expect(r.variables).toHaveLength(1);
    const name = r.variables[0]?.name;
    const p0 = r.pages[0]?.objects[0] as unknown as { props: { content: string } };
    const p1 = r.pages[1]?.objects[0] as unknown as { props: { content: string } };
    // Both pages reference the single kept variable by the same content marker.
    expect(p0.props.content).toBe(`«${name}»`);
    expect(p1.props.content).toBe(`«${name}»`);
  });

  it('keeps separate variables for a shared ^FN slot with divergent defaults', () => {
    // ^FN is scoped per ^XA format; merging Bob onto Alice would lose page 2's
    // default (regeneration would then emit page 1's). The second Variable
    // moves to the next free slot so fnNumber stays document-unique.
    const zpl =
      '^XA^FXField: GTIN^FO10,10^A0N,30,30^FN1^FDAlice^FS^XZ\n' +
      '^XA^FO10,10^A0N,30,30^FN1^FDBob^FS^XZ';
    const r = importZplText(zpl, 8);
    expect(r.variables).toHaveLength(2);
    expect(r.variables.map((v) => v.fnNumber)).toEqual([1, 2]);
    expect(r.variables.map((v) => v.defaultValue)).toEqual(['Alice', 'Bob']);
    const [v0, v1] = r.variables;
    expect(v0!.name).not.toBe(v1!.name);
    const p0 = r.pages[0]?.objects[0] as unknown as { props: { content: string } };
    const p1 = r.pages[1]?.objects[0] as unknown as { props: { content: string } };
    expect(p0.props.content).toBe(`«${v0!.name}»`);
    expect(p1.props.content).toBe(`«${v1!.name}»`);
  });

  it('renumbers around every source ^FN in the document (overlay bytes keep them)', () => {
    // Page 2's divergent ^FN1 must not land on fn 2: page 3's genuine ^FN2
    // stays in overlays/replay, so the renumbering skips to fn 3.
    const zpl =
      '^XA^FO10,10^A0N,30,30^FN1^FDa^FS^XZ\n' +
      '^XA^FO10,10^A0N,30,30^FN1^FDb^FS^XZ\n' +
      '^XA^FO10,10^A0N,30,30^FN2^FDz^FS^XZ';
    const r = importZplText(zpl, 8);
    expect(r.variables.map((v) => v.fnNumber)).toEqual([1, 3, 2]);
    expect(r.variables.map((v) => v.defaultValue)).toEqual(['a', 'b', 'z']);
    expect(r.report.findings.some((f) => f.kind === 'fnRenumbered')).toBe(true);
  });

  it('reserves lowercase source ^fn slots too (parser is case-insensitive)', () => {
    // A raw case-sensitive scan would miss ^fn2 and renumber page 2 onto it.
    const zpl =
      '^XA^FO10,10^A0N,30,30^FN1^FDa^FS^XZ\n' +
      '^XA^FO10,10^A0N,30,30^FN1^FDb^FS^XZ\n' +
      '^XA^FO10,10^A0N,30,30^fn2^FDz^FS^XZ';
    const r = importZplText(zpl, 8);
    expect(r.variables.map((v) => v.fnNumber)).toEqual([1, 3, 2]);
    expect(r.variables.map((v) => v.defaultValue)).toEqual(['a', 'b', 'z']);
  });

  it('treats an empty ^FD default as a bare declaration, not a divergent value', () => {
    // Declaration-first: the valued page backfills the shared Variable.
    const first = importZplText(
      '^XA^FO10,10^A0N,30,30^FN1^FD^FS^XZ\n^XA^FO10,10^A0N,30,30^FN1^FDAlice^FS^XZ',
      8,
    );
    expect(first.variables).toHaveLength(1);
    expect(first.variables[0]?.defaultValue).toBe('Alice');
    // Value-first: the bare declaration merges onto the valued Variable.
    const second = importZplText(
      '^XA^FO10,10^A0N,30,30^FN1^FDAlice^FS^XZ\n^XA^FO10,10^A0N,30,30^FN1^FD^FS^XZ',
      8,
    );
    expect(second.variables).toHaveLength(1);
    expect(second.variables[0]?.defaultValue).toBe('Alice');
  });

  it('renames the ^FX-hinted marker when a divergent slot renumbers (GTIN -> GTIN_2)', () => {
    const zpl =
      '^XA^FXField: GTIN^FO10,10^A0N,30,30^FN1^FDAlice^FS^XZ\n' +
      '^XA^FXField: GTIN^FO10,10^A0N,30,30^FN1^FDBob^FS^XZ';
    const r = importZplText(zpl, 8);
    expect(r.variables.map((v) => v.name)).toEqual(['GTIN', 'GTIN_2']);
    const p1 = r.pages[1]?.objects[0] as unknown as { props: { content: string } };
    expect(p1.props.content).toBe('«GTIN_2»');
  });

  it('falls back to the lossy merge with a finding when all 99 slots are taken', () => {
    // One block occupying every fn slot, then a divergent reuse of ^FN1.
    const fields = Array.from({ length: 99 }, (_, k) =>
      `^FO10,${10 + k}^A0N,10,10^FN${k + 1}^FDv${k + 1}^FS`,
    ).join('');
    const zpl = `^XA${fields}^XZ\n^XA^FO10,10^A0N,30,30^FN1^FDdivergent^FS^XZ`;
    const r = importZplText(zpl, 8);
    expect(r.variables).toHaveLength(99);
    // fn-unique invariant holds even in the exhaustion fallback.
    expect(new Set(r.variables.map((v) => v.fnNumber)).size).toBe(99);
    expect(r.report.findings.some((f) => f.kind === 'fnDefaultDropped')).toBe(true);
    // Page 2's marker is rewired onto the first page's Variable (lossy).
    const p1 = r.pages[1]?.objects[0] as unknown as { props: { content: string } };
    expect(p1.props.content).toBe(`«${r.variables[0]?.name}»`);
  });
});

describe('routeSetupCommands', () => {
  const HEX = '01020304';
  // Preamble setup font + ^ST + one object (page gets an overlay to strip).
  const STREAM =
    `~DYE:SETUP,A,T,4,,${HEX}\n` +
    `^XA^ST05,20,2026,12,00,00^FO10,10^A0N,20,0^FDhi^FS^XZ`;

  it('keep leaves profile and overlay untouched', () => {
    const imported = importZplText(STREAM, 8);
    expect(imported.pages[0]?.overlay).toBeDefined();
    const { printerProfile, pages } = routeSetupCommands('keep', imported);
    expect(printerProfile).toBe(imported.printerProfile);
    expect(pages).toBe(imported.pages);
    expect(printerProfile.setRealtimeClock).toBeDefined();
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:SETUP.TTF' }]);
  });

  it('keeps the query of a routed page, since the model regenerates it, and names only the device action it loses', () => {
    const imported = importZplText('^XA^JUS~HS~JC^FO10,10^A0N,20,0^FDhi^FS^XZ', 8);
    expect(imported.report.hostQuery).toEqual(['~HS']);
    expect(commandsLostByRouting(imported.report)).toEqual(['~JC']);
    const { pages, keptPageIndexes } = routeSetupCommands('setupScript', imported);
    expect(pages[0]?.overlay).toBeUndefined();
    expect(generateMultiPageZPL(imported.labelConfig as LabelConfig, pages, imported.variables)).toContain('~HS');
    expect(resolveRoutedReport(imported.report, keptPageIndexes).hostQuery).toEqual(['~HS']);
  });

  it('setupScript keeps the profile but drops the overlay of replay-risk pages', () => {
    const imported = importZplText(STREAM, 8);
    const { printerProfile, pages } = routeSetupCommands('setupScript', imported);
    expect(printerProfile.setRealtimeClock).toBeDefined();
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:SETUP.TTF' }]);
    expect(pages[0]?.overlay).toBeUndefined();
    // Objects survive; only the byte-exact overlay is dropped.
    expect(pages[0]?.objects).toHaveLength(1);
  });

  it('remove strips the setup profile fields but keeps setupFonts and drops the overlay', () => {
    const imported = importZplText(STREAM, 8);
    const { printerProfile, pages } = routeSetupCommands('remove', imported);
    expect(printerProfile.setRealtimeClock).toBeUndefined();
    expect(printerProfile.setupFonts).toEqual([{ path: 'E:SETUP.TTF' }]);
    expect(pages[0]?.overlay).toBeUndefined();
    expect(pages[0]?.objects).toHaveLength(1);
  });

  it('remove yields an empty profile when there is no setup font', () => {
    const imported = importZplText('^XA^ST05,20,2026,12,00,00^FO10,10^A0N,20,0^FDhi^FS^XZ', 8);
    const { printerProfile } = routeSetupCommands('remove', imported);
    expect(printerProfile).toEqual({});
  });

  it('only strips the overlay of pages that carry a replay-risk command', () => {
    // Page 1 has ^ST (replay-risk), page 2 is clean.
    const zpl =
      `^XA^ST05,20,2026,12,00,00^FO10,10^A0N,20,0^FDp1^FS^XZ\n` +
      `^XA^FO10,10^A0N,20,0^FDp2^FS^XZ`;
    const imported = importZplText(zpl, 8);
    expect(imported.pages[0]?.overlay).toBeDefined();
    expect(imported.pages[1]?.overlay).toBeDefined();
    const { pages } = routeSetupCommands('setupScript', imported);
    expect(pages[0]?.overlay).toBeUndefined();
    expect(pages[1]?.overlay).toBeDefined();
  });

  it('exports the setup command on keep but omits it on setupScript/remove', () => {
    const imported = importZplText(STREAM, 8);
    const label = { widthMm: 100, heightMm: 60, dpmm: 8, ...imported.labelConfig } as LabelConfig;
    const exportOf = (choice: Parameters<typeof routeSetupCommands>[0]) =>
      generateMultiPageZPL(label, routeSetupCommands(choice, imported).pages);
    // keep replays verbatim; the other two regenerate (never emits setup).
    expect(exportOf('keep')).toContain('^ST');
    expect(exportOf('setupScript')).not.toContain('^ST');
    expect(exportOf('remove')).not.toContain('^ST');
  });

  it('exports a mixed multi-page result cleanly (regenerated risk page + verbatim clean page)', () => {
    const zpl =
      `^XA^ST05,20,2026,12,00,00^FO10,10^A0N,20,0^FDp1^FS^XZ\n` +
      `^XA^FO10,10^A0N,20,0^FDp2^FS^XZ`;
    const imported = importZplText(zpl, 8);
    const label = { widthMm: 100, heightMm: 60, dpmm: 8, ...imported.labelConfig } as LabelConfig;
    const out = generateMultiPageZPL(label, routeSetupCommands('setupScript', imported).pages);
    expect(out).not.toContain('^ST');
    expect(out).toContain('p1'); // regenerated risk page keeps its content
    expect(out).toContain('p2'); // clean page replays verbatim
    // Both label blocks survive the overlay/regen mix, none doubled or merged.
    expect(out.match(/\^XA/g)).toHaveLength(2);
    expect(out.match(/\^XZ/g)).toHaveLength(2);
  });
});

describe('raw binary payloads across import -> export', () => {
  it('re-emits a raw binary ^GFB text-safe instead of replaying raw bytes', () => {
    // A verbatim replay of the raw binary span would be corrupted by the
    // UTF-8 write-out; it must re-emit from the wrapped model bytes.
    const bin = String.fromCharCode(0x5e, 0x46, 0x53, 0x2c, 0x7e, 0x80, 0xff, 0x0a);
    const zpl = `^XA^FO0,0^GFB,8,8,1,${bin}^FS^XZ`;
    const imported = importZplText(zpl, 8);
    const label = { widthMm: 100, heightMm: 60, dpmm: 8, ...imported.labelConfig } as LabelConfig;
    const out = generateMultiPageZPL(label, imported.pages);
    expect(out).toContain(':B64:');
    expect(/[^\t\n\r\x20-\x7E]/.test(out)).toBe(false);
  });
});

describe('byte-counted text-safe payloads across import -> export', () => {
  it('re-emits a LF-bearing byte-counted ^GFB wrapped instead of verbatim', () => {
    // The bytes survive our own write, but any CRLF-normalizing hop would
    // shift the count; the model cache is wrapped, the replay must use it.
    const bin = 'AB' + String.fromCharCode(10) + 'CD' + String.fromCharCode(10) + 'EF';
    const imported = importZplText(`^XA^FO0,0^GFB,8,8,1,${bin}^FS^XZ`, 8);
    const label = { widthMm: 100, heightMm: 60, dpmm: 8, ...imported.labelConfig } as LabelConfig;
    const out = generateMultiPageZPL(label, imported.pages);
    expect(out).toContain(':B64:');
  });

  it('replays untouched non-ASCII text segments verbatim (no false binary flag)', () => {
    // Non-ASCII is legitimate ^FD text; regenerating it would drop original
    // syntax like the ^CD remap alongside it.
    const src = '^XA^CD;^FO10;10^A0N;30;0^FDÄhre^FS^XZ';
    const imported = importZplText(src, 8);
    const label = { widthMm: 100, heightMm: 60, dpmm: 8, ...imported.labelConfig } as LabelConfig;
    const out = generateMultiPageZPL(label, imported.pages);
    expect(out).toContain('^CD;');
    expect(out).toContain('^FDÄhre');
  });

  it('keeps an orphan raw ~DY upload text-safe on export (no ^XG consumer)', () => {
    // No model object carries the upload; the raw segment itself must,
    // rewritten to the A + :B64: form instead of dropped by a full regen.
    const bin = String.fromCharCode(0x5e, 0x00, 0xff, 0x2c);
    const imported = importZplText(`^XA~DYR:ORPH,B,G,4,1,${bin}^FO10,10^A0N,20,0^FDx^FS^XZ`, 8);
    const label = { widthMm: 100, heightMm: 60, dpmm: 8, ...imported.labelConfig } as LabelConfig;
    const out = generateMultiPageZPL(label, imported.pages);
    expect(out).toContain('~DYR:ORPH,A,G,4,1,:B64:');
    expect(/[^\t\n\r\x20-\x7E]/.test(out)).toBe(false);
  });

  it('leaves a pasted non-latin1 payload verbatim instead of masking bytes', () => {
    // U+20AC has no byte truth left; a latin1 wrap would silently turn it
    // into 0xAC.
    const src = '^XA~DYR:EURO,B,G,4,1,€ABC^FO10,10^A0N,20,0^FDx^FS^XZ';
    const imported = importZplText(src, 8);
    const label = { widthMm: 100, heightMm: 60, dpmm: 8, ...imported.labelConfig } as LabelConfig;
    const out = generateMultiPageZPL(label, imported.pages);
    expect(out).toContain('~DYR:EURO,B,G,4,1,€ABC');
    expect(out).not.toContain(':B64:');
  });

  it('applies the wrap rule behind a ^CD delimiter remap too', () => {
    const bin = 'AB' + String.fromCharCode(10) + 'CD' + String.fromCharCode(10) + 'EF';
    const imported = importZplText(`^XA^CD;^FO0;0^GFB;8;8;1;${bin}^FS^XZ`, 8);
    const label = { widthMm: 100, heightMm: 60, dpmm: 8, ...imported.labelConfig } as LabelConfig;
    expect(generateMultiPageZPL(label, imported.pages)).toContain(':B64:');
  });
});

describe('replay-risk report helpers', () => {
  it('replayRiskFindings selects only the replayRisk kind', () => {
    const { report } = importZplText('^XA^KNfoo^FO0,0^A@N,20,0,E:A.TTF^FDx^FS^XZ', 8);
    // ^KN is replayRisk, ^A@ is a partial: only the former is selected.
    const risk = replayRiskFindings(report);
    expect(risk).toHaveLength(1);
    expect(risk[0]?.command).toBe('^KN');
  });

  it('resolveRoutedReport drops the replayRisk findings and bucket, keeps the rest', () => {
    const { report } = importZplText('^XA^KNfoo^FO0,0^A@N,20,0,E:A.TTF^FDx^FS^XZ', 8);
    expect(report.replayRisk).toContain('^KN');
    const stripped = resolveRoutedReport(report, [0]);
    expect(stripped.replayRisk).toEqual([]);
    expect(stripped.findings.some((f) => f.kind === 'replayRisk')).toBe(false);
    // The unrelated partial finding survives.
    expect(stripped.findings.some((f) => f.kind === 'partial')).toBe(true);
    expect(stripped.partial).toEqual(report.partial);
  });

  it('a recall row that switches the media sensor stops batching and stays a page', () => {
    const rows = (body: string) => `^XA^DFR:T.ZPL^FS^FO10,10^A0N,30,30^FN1^FS^XZ^XA^XFR:T.ZPL^FS${body}^FN1^FDa^FS^XZ^XA^XFR:T.ZPL^FS${body}^FN1^FDb^FS^XZ`;
    expect(importZplText(rows('~PH'), 8).batch?.dataset.rows).toEqual([['a'], ['b']]);
    expect(importZplText(rows('^JSA'), 8).batch).toBeUndefined();
  });

  it('resolveRoutedReport keeps a partial of a routed setup-only page as a document finding', () => {
    const imported = importZplText('^XA^SS999^SR0300^XZ', 8);
    expect(imported.report.partial).toEqual(['^SS', '^SR']);
    const routed = resolveRoutedReport(imported.report, []);
    expect(routed.partial).toEqual(['^SS', '^SR']);
    expect(routed.findings.every((f) => f.pageIndex === DOCUMENT_FINDING)).toBe(true);
  });

  it('resolveRoutedReport keeps the dropped-field bucket', () => {
    const { report } = importZplText('^XA^FO10,10^A0N,30,30^FDa^FO10,60^A0N,30,30^FDb^FS^XZ', 8);
    expect(resolveRoutedReport(report, [0]).unterminatedField).toEqual(['^FO10,10']);
  });

  it('resolveRoutedReport clears a deviceAction finding on a routed (overlay-dropped) page', () => {
    // ^ST and ~JC share page 0; the overlay drop moots the device action too.
    const { report } = importZplText('^XA^ST05,20,2026,12,00,00~JC^FO10,10^A0N,20,0^FDx^FS^XZ', 8);
    expect(report.deviceAction).toContain('~JC');
    const stripped = resolveRoutedReport(report, [0]);
    expect(stripped.deviceAction).toEqual([]);
    expect(stripped.findings.some((f) => f.kind === 'deviceAction')).toBe(false);
  });

  it('resolveRoutedReport keeps a deviceAction finding on a page that was not routed', () => {
    // Page 1's device action keeps its overlay, so its warning survives.
    const zpl =
      '^XA^ST05,20,2026,12,00,00^FO10,10^A0N,20,0^FDp1^FS^XZ\n' +
      '^XA~JC^FO10,10^A0N,20,0^FDp2^FS^XZ';
    const { report } = importZplText(zpl, 8);
    const stripped = resolveRoutedReport(report, [0, 1]);
    expect(stripped.deviceAction).toContain('~JC');
  });

  it('drops findings on a removed page and remaps survivors to the new index', () => {
    // Page 0 (setup-only, ^LF finding) is routed away; page 1 has an ^A@ partial.
    const zpl =
      '^XA^ST05,20,2026,12,00,00^LF^XZ\n' +
      '^XA^FO0,0^A@N,20,0,E:A.TTF^FDx^FS^XZ';
    const imported = importZplText(zpl, 8);
    const { pages, keptPageIndexes } = routeSetupCommands('remove', imported);
    expect(pages).toHaveLength(1); // the setup-only page 0 is dropped
    expect(keptPageIndexes).toEqual([1]);
    const stripped = resolveRoutedReport(imported.report, keptPageIndexes);
    // The removed page's ^LF finding is gone; the survivor is remapped to page 0.
    expect(stripped.browserLimit).toEqual([]);
    expect(stripped.findings.some((f) => f.kind === 'browserLimit')).toBe(false);
    const partial = stripped.findings.filter((f) => f.kind === 'partial');
    expect(partial).toHaveLength(1);
    expect(partial[0]?.pageIndex).toBe(0);
  });
});

describe('a host command in the import report', () => {
  it('drops a format command behind the closing ^XZ, as the printer ignores it', () => {
    const after = importZplText('^XA^FO10,10^A0N,20,20^FDx^FS^XZ^HWR:*.*', 8);
    expect(after.pages.map((p) => p.hostCommands)).toEqual([undefined]);
    expect(after.report.findings.filter((f) => f.kind === 'partial').map((f) => f.command)).toEqual(['^HW']);
    const twice = importZplText('^XA^HWR:*.*^XZ^HWR:*.*', 8);
    expect(twice.pages[0]?.hostCommands).toEqual(['^HWR:*.*']);
  });

  it('treats a stream whose only XA carries the tilde as wrapper-less, so a format command there is asked', () => {
    expect(importZplText('~XA^HWR:*.*^FO10,10^A0N,20,20^FDx^FS', 8).pages[0]?.hostCommands).toEqual(['^HWR:*.*']);
  });

  it('drops a format command behind a ^DF anywhere in the block, keeping only the field question', () => {
    const r = importZplText('^XA^FO10,10^A0N,20,20^FN1^FS^DFR:A.ZPL^FS^HWR:*.*^HV1,20^XZ', 8);
    expect(r.pages[0]?.hostCommands).toEqual(['^HV1,20']);
    expect(r.report.findings.filter((f) => f.kind === 'partial').map((f) => f.command)).toContain('^HW');
  });

  it('keeps the query when the overlay never formed, since the model carries it', () => {
    const r = importZplText('^XA~HS^FO20,40^GB50,50,2^GB60,60,2^FS^XZ', 8);
    expect(r.pages[0]?.overlay).toBeUndefined();
    expect(r.pages[0]?.hostCommands).toEqual(['~HS']);
    expect(generateMultiPageZPL(r.labelConfig as LabelConfig, r.pages, r.variables)).toContain('~HS');
  });

  it('is a host query, never an unknown or hardware-limited command', () => {
    for (const [zpl, command] of [['~HS', '~HS'], ['^XA~HS^XZ', '~HS'], ['^XA^HT^XZ', '^HT'], ['^XA^HWR:*.*^XZ', '^HWR:*.*']] as const) {
      const kinds = importZplText(zpl, 8).report.findings.map((f) => [f.kind, f.command]);
      expect(kinds).toContainEqual(['hostQuery', command]);
      expect(kinds.filter(([k]) => k === 'unknown' || k === 'browserLimit')).toEqual([]);
    }
  });

  it('reports every occurrence on its page and none on the rows that replay a template', () => {
    const r = importZplText('^XA~HS~HS^FO10,10^A0N,20,20^FDx^FS^XZ', 8);
    expect(r.report.findings.filter((f) => f.kind === 'hostQuery').map((f) => f.command)).toEqual(['~HS', '~HS']);
    const NL = String.fromCharCode(10);
    const replayed = importZplText(['^XA^DFR:A.ZPL^FS~HS^FO10,10^A0N,30,30^FN1^FS^XZ', '^XA^XFR:A.ZPL^FS^FN1^FDone^FS^XZ', '^XA^XFR:A.ZPL^FS^FN1^FDtwo^FS^XZ'].join(NL), 8);
    expect(replayed.report.findings.filter((f) => f.kind === 'hostQuery').map((f) => [f.command, f.pageIndex])).toEqual([['~HS', 0]]);
  });
});

describe('a bare query page', () => {
  it('keeps a host command that shares the paste with fields, and exports it wrapped', () => {
    const r = importZplText('~HS^FO10,10^A0N,20,20^FDx^FS', 8);
    expect(r.pages[0]?.objects).toHaveLength(1);
    const out = generateMultiPageZPL(r.labelConfig as LabelConfig, r.pages, r.variables);
    expect(documentReplies(out).commands).toEqual(['~HS']);
    expect(out.startsWith('^XA')).toBe(true);
    expect(out.trimEnd().endsWith('^XZ')).toBe(true);
  });

  it('wraps a format host command, which answers only inside a format', () => {
    const r = importZplText('^HWR:*.*', 8);
    expect(generateMultiPageZPL(r.labelConfig as LabelConfig, r.pages, r.variables)).toBe('^XA\n^HWR:*.*\n^XZ');
    const trailing = importZplText('^HWR:*.*\n', 8);
    expect(generateMultiPageZPL(trailing.labelConfig as LabelConfig, trailing.pages, trailing.variables)).toBe('^XA\n^HWR:*.*\n^XZ');
  });

  it('closes the wrapper with the prefix a ^CC left in force', () => {
    const r = importZplText('^CC##FO10,10#A0N,20,20#FDx#FS~HS', 8);
    expect(generateMultiPageZPL(r.labelConfig as LabelConfig, r.pages, r.variables)).toBe('^XA\n^CC##FO10,10#A0N,20,20#FDx#FS~HS\n#XZ');
  });

  it('wraps a bare stream only where a command needs the format, whatever caret spells it', () => {
    const remapped = importZplText('~CC#\n#HWR:*.*', 8);
    const out = generateMultiPageZPL(remapped.labelConfig as LabelConfig, remapped.pages, remapped.variables);
    expect(out.startsWith('^XA')).toBe(true);
    expect(documentReplies(out).commands).toEqual(['^HWR:*.*']);
    const immediate = importZplText('^CC#~HS', 8);
    expect(generateMultiPageZPL(immediate.labelConfig as LabelConfig, immediate.pages, immediate.variables)).toBe('^CC#~HS');
  });

  it('leaves an unbalanced paste alone, so a stray ^XZ is not closed twice, and still asks from the model', () => {
    const r = importZplText('~HS^FO10,10^A0N,20,20^FDx^FS^XZ', 8);
    expect(r.unbalanced?.kind).toBe('strayXz');
    expect(r.pages[0]?.overlay).toBeUndefined();
    expect(generateMultiPageZPL(r.labelConfig as LabelConfig, r.pages, r.variables)).toContain('~HS');
    expect(documentHasContent(importZplText('~HS^XZ', 8))).toBe(true);
  });

  it('rewrites the stored-format path in place instead of adding a second ^DF', () => {
    const r = importZplText('^DFR:A.ZPL^FS~HS', 8);
    const out = generateMultiPageZPL(r.labelConfig as LabelConfig, r.pages, r.variables);
    expect(out.split('^DF')).toHaveLength(2);
    expect(out).toContain('^DFR:A.ZPL^FS~HS');
  });

  it('drops a device action with the overlay of a bare field paste, since the wrapper regenerates without it', () => {
    const r = importZplText('~JA^FO10,10^A0N,20,20^FDx^FS', 8);
    expect(r.pages[0]?.overlay).toBeUndefined();
    expect(r.report.deviceAction).toEqual([]);
  });

  it('records an open tail, so an appended field gets its ^FS before the added ^XZ', () => {
    const r = importZplText('~HS^FO10,10^A0N,20,20^FDx', 8);
    expect(r.pages[0]?.overlay?.openTail).toBe(true);
  });

  it('keeps the lossyEdit finding, because the page replays its overlay', () => {
    const r = importZplText('^LRY~HS', 8);
    expect(r.pages[0]?.overlay).toBeDefined();
    expect(r.report.findings.some((f) => f.kind === 'lossyEdit')).toBe(true);
  });
});

describe('documentHasContent', () => {
  const has = (zpl: string) => documentHasContent(importZplText(zpl, 8));

  it('counts a host command as content', () => {
    expect(has('^XA\n~HS\n^XZ')).toBe(true);
    expect(has('^XA^HWE:*.*^XZ')).toBe(true);
  });

  it('counts objects, label config and profile fields as content', () => {
    expect(has('^XA^FO10,10^A0N,20,20^FDx^FS^XZ')).toBe(true);
    expect(has('^XA^PW800^XZ')).toBe(true);
    expect(has('^JZY')).toBe(true);
  });

  it('rejects a format that neither asks nor draws', () => {
    expect(has('^XA^XZ')).toBe(false);
    expect(has('no zpl here')).toBe(false);
  });
});

describe('printerCommandFindings', () => {
  it('returns replayRisk and deviceAction findings together', () => {
    const { report } = importZplText('^XA^KNfoo~JC^FO10,10^A0N,20,0^FDx^FS^XZ', 8);
    const kinds = printerCommandFindings(report).map((f) => f.kind).sort();
    expect(kinds).toEqual(['deviceAction', 'replayRisk']);
  });
});

describe('mergeSetupEntries', () => {
  it('unions incoming onto existing, deduped by normalized path', () => {
    const existing = [{ path: 'E:OLD.TTF' }, { path: 'E:SHARED.TTF' }];
    const incoming = [{ path: 'e:shared.ttf' }, { path: 'E:NEW.TTF' }];
    const { merged, changed } = mergeSetupEntries(existing, incoming);
    expect(merged).toEqual([
      { path: 'E:OLD.TTF' },
      { path: 'E:SHARED.TTF' },
      { path: 'E:NEW.TTF' },
    ]);
    expect(changed).toBe(1);
  });

  it('returns the incoming set when there is no existing profile', () => {
    expect(mergeSetupEntries(undefined, [{ path: 'E:A.TTF' }]).merged).toEqual([{ path: 'E:A.TTF' }]);
  });

  it('replaces an entry whose bytes changed under the same path, in place', () => {
    const { merged, changed } = mergeSetupEntries(
      [{ path: 'R:A.GRF', gfa: '^GFA,4,4,1,00000000' }, { path: 'R:B.GRF', gfa: '^GFA,4,4,1,11111111' }],
      [{ path: 'r:a.grf', gfa: '^GFA,4,4,1,FFFFFFFF' }],
    );
    expect(merged).toEqual([{ path: 'R:A.GRF', gfa: '^GFA,4,4,1,FFFFFFFF' }, { path: 'R:B.GRF', gfa: '^GFA,4,4,1,11111111' }]);
    // Replaced bytes are news, or the summary would close without naming a changed profile.
    expect(changed).toBe(1);
  });
});

describe('routeSetupCommands - setup-only pages', () => {
  it('drops a setup-only block to no page on remove/setupScript', () => {
    const imported = importZplText('^XA^ST05,20,2026,12,00,00^XZ', 8);
    expect(imported.pages).toHaveLength(1); // the empty block is a page pre-routing
    const setupScript = routeSetupCommands('setupScript', imported);
    expect(setupScript.pages).toHaveLength(0);
    expect(setupScript.keptPageIndexes).toEqual([]);
    expect(routeSetupCommands('remove', imported).pages).toHaveLength(0);
  });

  it('keeps a real page and drops only the setup-only block in a mixed import', () => {
    const zpl =
      '^XA^FO10,10^A0N,20,0^FDreal^FS^XZ\n' +
      '^XA^ST05,20,2026,12,00,00^XZ';
    const imported = importZplText(zpl, 8);
    const { pages, keptPageIndexes } = routeSetupCommands('remove', imported);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.objects).toHaveLength(1);
    expect(keptPageIndexes).toEqual([0]); // page 1 (setup-only) dropped
  });

  it('keeps the setup-only block as a page on keep (overlay round-trips it)', () => {
    const imported = importZplText('^XA^ST05,20,2026,12,00,00^XZ', 8);
    const { pages, keptPageIndexes } = routeSetupCommands('keep', imported);
    expect(pages).toHaveLength(1);
    expect(keptPageIndexes).toEqual([0]);
  });

  it('flags divergent ^PW/^LL between blocks as mixedPageGeometry', () => {
    const imported = importZplText('^XA^PW400^LL200^FO10,10^FDA^FS^XZ^XA^PW800^LL400^FO10,10^FDB^FS^XZ', 8);
    expect(imported.mixedPageGeometry).toBe(true);
    const finding = imported.report.findings.find((f) => f.kind === 'mixedPageGeometry');
    expect(finding).toBeDefined();
    expect(describeFinding(finding!, fallbackTranslations.importReport).title).toMatch(/Multiple label sizes/);
  });

  it('does not flag a shared explicit size (^PW/^LL persist across ^XA)', () => {
    const imported = importZplText('^XA^PW800^LL400^FO10,10^FDA^FS^XZ^XA^FO10,10^FDB^FS^XZ', 8);
    expect(imported.mixedPageGeometry).toBe(false);
  });
});

describe('importZplText - ~DT, ~DU, ~DS, ~DB and ~DE downloads replay from their parsed header and counted payload', () => {
  const HEX = '01020304';
  const DB_DATA = '#0025.5.16.2.5.18.\nOOFF OOFF FFOO FFOO FFFF';
  const DB = `~DBR:TIMES.FNT,N,5,24,3,10,2,ZEBRA 1992,\n${DB_DATA}\n`;
  const AM = '^FO0,0^AMN,30,30^FDX^FS';

  it('files each download under the name the guide spells, binds the stream\'s own ^CW and carries the rebuilt command', () => {
    const cases = [
      [`~DTR:FONT,4,${HEX}`, 'R:FONT.DAT', `~DTR:FONT.DAT,4,${HEX}`],
      [`~DUE:KANJI,4,${HEX}`, 'E:KANJI.FNT', `~DUE:KANJI.FNT,4,${HEX}`],
      [`~DSR:INTEL,4,${HEX}`, 'R:INTEL.FNT', `~DSR:INTEL.FNT,4,${HEX}`],
      [DB, 'R:TIMES.FNT', `~DBR:TIMES.FNT,N,5,24,3,10,2,ZEBRA 1992,\n${DB_DATA}`],
      [`~DER:JIS,4,${HEX}`, 'R:JIS.DAT', `~DER:JIS.DAT,4,${HEX}`],
    ] as const;
    for (const [upload, path, download] of cases) {
      const r = importZplText(`${upload}\n^XA^CWM,${path}${AM}^XZ`, 8);
      expect(r.labelConfig.customFonts?.find((m) => m.alias === 'M')).toEqual(expect.objectContaining({ path }));
      expect(r.labelConfig.customFonts?.find((m) => m.alias === 'M')?.embedInZpl).toBeUndefined();
      expect(hasFontBytes(path)).toBe(false);
      expect(r.printerProfile.setupFonts).toEqual([{ path, download }]);
      expect(r.report.findings).toEqual([]);
    }
  });

  it('carries exactly the counted payload, so a line the printer would read as a command never enters the script', () => {
    const sgd = importZplText(`~DSR:X,4,${HEX}\n! U1 setvar "ip.dhcp.enable" "off"\n^XA^CWM,R:X.FNT${AM}^XZ`, 8);
    expect(sgd.printerProfile.setupFonts).toEqual([{ path: 'R:X.FNT', download: `~DSR:X.FNT,4,${HEX}` }]);
    expect(generateSetupScript(sgd.printerProfile as PrinterProfile)).not.toContain('setvar');
    const dataCaret = importZplText(`^XA^CC#^XZ\n~DSR:Y,4,${HEX}^XZeaten\n#XA#XZ`, 8);
    expect(dataCaret.printerProfile.setupFonts).toEqual([{ path: 'R:Y.FNT', download: `~DSR:Y.FNT,4,${HEX}` }]);
    const wrapped = importZplText(`~DTR:WRAP,4,01\r\n02 03\n04\n^XA^CWM,R:WRAP.DAT${AM}^XZ`, 8);
    expect(wrapped.printerProfile.setupFonts).toEqual([{ path: 'R:WRAP.DAT', download: `~DTR:WRAP.DAT,4,${HEX}` }]);
  });

  it('speaks ZPL in the rebuilt header whatever ^CT and ^CD the stream used', () => {
    const r = importZplText(`^XA^CT#^CD;^XZ\n#DTR:FONT;4;${HEX}\n^XA^CWM;R:FONT.DAT${AM.split(',').join(';')}^XZ`, 8);
    expect(r.printerProfile.setupFonts).toEqual([{ path: 'R:FONT.DAT', download: `~DTR:FONT.DAT,4,${HEX}` }]);
    const db = importZplText(`^XA^CD;^XZ\n~DBR:T8.FNT;N;5;24;3;10;2;C;\n#0025.\n00FF\n`, 8);
    expect(db.printerProfile.setupFonts).toEqual([{ path: 'R:T8.FNT', download: '~DBR:T8.FNT,N,5,24,3,10,2,C,\n#0025.\n00FF' }]);
  });

  it('refuses a ~DB whose header or glyph segment holds what no replay could carry, and keeps its file out of the profile', () => {
    for (const bad of [
      '^XA^CD;^XZ\n~DBR:T.FNT;N;5;24;3;10;2;ZEBRA, INC;\n#0025.\n00FF',
      '~DBR:T.FNT,N,5,24\n#0025.\n00FF',
      '~DBR:T.FNT,N,5,24,3,10,2,ZEBRA~1992,\n#0025.\n00FF',
      '~DBR:T.FNT,N,5,24,3,10,2,C,\n#0025.\n00FF\n! U1 setvar "a" "b"',
    ]) {
      const r = importZplText(`${bad}\n^XA^FO0,0^GB10,10,1^FS^XZ`, 8);
      expect(r.printerProfile.setupFonts, bad).toBeUndefined();
      expect(r.report.findings.filter((f) => f.kind === 'browserLimit').map((f) => f.reason), bad).toEqual([bad.includes('5,24\n') ? 'malformed' : 'undecodable']);
    }
  });

  it('keeps a download past the profile cap in the ledger only, with a finding that names the command', () => {
    const r = importZplText(`~DUR:BIG,600000,${'AB'.repeat(600000)}\n^XA^CWM,R:BIG.FNT${AM}^XZ`, 8);
    expect(r.labelConfig.customFonts?.find((m) => m.alias === 'M')?.path).toBe('R:BIG.FNT');
    expect(r.printerProfile.setupFonts).toBeUndefined();
    expect(r.report.findings.map((f) => [f.command, f.loss])).toEqual([['~DU', 'oversizeFontUpload']]);
  });

  it('names the command of a font whose file name the profile refuses', () => {
    const r = importZplText(`~DUR:${'A'.repeat(130)},4,${HEX}\n^XA^FO0,0^GB10,10,1^FS^XZ`, 8);
    expect(r.printerProfile.setupFonts).toBeUndefined();
    expect(r.report.findings.map((f) => [f.command, f.loss])).toEqual([['~DU', 'unshippableFontName']]);
  });

  it('reports undecodable and malformed downloads as browserLimit findings', () => {
    const reasons = (zpl: string) => importZplText(zpl, 8).report.findings.map((f) => [f.kind, f.command.slice(0, 3), f.reason]);
    expect(reasons('~DTR:ARIAL,59494,:Z64:H4sICMB8:a1b2')).toEqual([['browserLimit', '~DT', 'undecodable']]);
    expect(reasons('~DER:UTF8.DAT,59494,:Z64:H4sICMB8:a1b2')).toEqual([['browserLimit', '~DE', 'undecodable']]);
    expect(reasons('~DYR:LOGO,A,P,4,,89504E47')).toEqual([['browserLimit', '~DY', 'undecodable']]);
    expect(reasons('~DBR:T.FNT,N,5,24,3,10,2,C,:Z64:H4sICMB8:a1b2')).toEqual([['browserLimit', '~DB', 'undecodable']]);
    expect(reasons('~DTR:FONT,8,0102')).toEqual([['browserLimit', '~DT', 'malformed']]);
    expect(reasons('~DTR:FONT')).toEqual([['browserLimit', '~DT', 'malformed']]);
    expect(reasons('~DTR:FONT,0,:Z64:H4sICMB8:a1b2')).toEqual([['browserLimit', '~DT', 'malformed']]);
    expect(reasons('~DYR:X,Q,T,4,,00000000')).toEqual([['browserLimit', '~DY', 'malformed']]);
  });

  it('leaves a caret ^DT unknown, since the catalog knows only the tilde form', () => {
    const caret = importZplText('^XA^DTR:FONT,4,01020304^XZ', 8);
    expect(caret.report.findings.map((f) => f.kind)).toEqual(['unknown']);
  });

  it('treats a second upload under the same name as a replacement once a page printed with the first', () => {
    const r = importZplText(`~DTE:SAME,4,0001FFAB\n^XA^CWM,E:SAME.DAT${AM}^XZ\n~DTE:SAME,4,0001FFAC`, 8);
    expect(r.report.findings.filter((f) => f.loss === 'fontVersionReplaced')).toHaveLength(1);
    expect(r.printerProfile.setupFonts).toEqual([{ path: 'E:SAME.DAT', download: '~DTE:SAME.DAT,4,0001FFAC' }]);
  });

  it('judges a ~DB replacement on its cell metrics as well as its glyphs', () => {
    const glyphs = `\n#0025.5.16.2.5.18.\nOOFF FFOO`;
    const r = importZplText(`~DBR:M.FNT,N,5,24,3,10,2,C,${glyphs}\n^XA^CWM,R:M.FNT${AM}^XZ\n~DBR:M.FNT,N,6,24,3,10,2,C,${glyphs}`, 8);
    expect(r.report.findings.filter((f) => f.loss === 'fontVersionReplaced')).toHaveLength(1);
    expect(r.printerProfile.setupFonts?.[0]?.download).toContain(',N,6,24,');
  });

  it('drops a replayed download the stream deleted again with ^ID', () => {
    const r = importZplText(`~DSR:GONE,4,${HEX}\n^XA^IDR:GONE.FNT^FS^XZ`, 8);
    expect(r.printerProfile.setupFonts).toBeUndefined();
  });

  it('decodes a line-wrapped hex payload as the printer does, for ~DY too', () => {
    for (const upload of ['~DYR:WRAP,A,T,4,,0102\n0304', '~DYR:WRAP,A,T,4,,0102\r\n0304']) {
      const r = importZplText(`${upload}\n^XA^CWM,R:WRAP.TTF${AM}^XZ`, 8);
      expect(r.report.findings).toEqual([]);
      expect(generateZPL({ ...r.labelConfig, widthMm: 50, heightMm: 30, dpmm: 8 }, r.pages[0]!.objects)).toContain('~DYR:WRAP.TTF,A,T,4,,01020304');
    }
  });

  it('replaces a setup font by path when its download changed, and keeps one that did not', () => {
    const one = { path: 'R:X.FNT', download: '~DSR:X.FNT,4,01020304' };
    const same = mergeSetupEntries([one], [{ ...one }]);
    expect(same.changed).toBe(0);
    const other = mergeSetupEntries([one], [{ path: 'R:X.FNT', download: '~DSR:X.FNT,4,05060708' }]);
    expect(other.merged).toEqual([{ path: 'R:X.FNT', download: '~DSR:X.FNT,4,05060708' }]);
    expect(other.changed).toBe(1);
  });
});

describe('stored format names in the parser and the reply walk', () => {
  const read = (df: string, xf: string) => {
    const zpl = `^XA^DF${df}^FS^FO10,10^A0N,30,30^FN1^FS^HV1,20,H,E^XZ^XA^XF${xf}^FS^FN1^FDx^FS^XZ`;
    const { pages } = parseZPL(zpl, 8);
    return { stored: pages[0]?.storedFormatPath, replayed: pages[1]?.recall !== undefined, held: documentReplies(zpl).held };
  };

  it('stores and recalls R:UNKNOWN.ZPL where the path names no format', () => {
    for (const [df, xf] of [['', ''], ['R:', 'R:'], [' ', 'R:UNKNOWN.ZPL'], ['R:UNKNOWN', '']] as const) {
      expect(read(df, xf)).toEqual({ stored: 'R:UNKNOWN.ZPL', replayed: true, held: true });
    }
  });

  it('stores a 12-character name ^DF keeps, but neither the parser nor the reply walk recalls it under ^XF', () => {
    expect(read('R:ABCDEFGHIJKL.ZPL', 'R:ABCDEFGHIJKL.ZPL')).toEqual({ stored: 'R:ABCDEFGHIJKL.ZPL', replayed: false, held: false });
  });

  it('recalls a format under a bare name or .ZPL, not under another extension', () => {
    for (const xf of ['R:A.GRF', 'R:A.XYZ']) expect(read('R:A.ZPL', xf)).toEqual({ stored: 'R:A.ZPL', replayed: false, held: false });
    expect(read('R:A', 'R:A')).toEqual({ stored: 'R:A.ZPL', replayed: true, held: true });
  });
});

describe('a stored format in the layout of forms whose variable a rotated QR code reads too', () => {
  it('folds the ^FB slot back onto its variable and keeps the layout of forms when the source of the page is applied', () => {
    const label: LabelConfig = { widthMm: 100, heightMm: 150, dpmm: 8 };
    const leaf = (id: string, type: LeafType, extra: object, y: number): LeafObject =>
      ({ id, type, x: 20, y, rotation: 0, positionType: 'FO', props: { ...ObjectRegistry[type].defaultProps, content: '«field_1»', ...extra } }) as LeafObject;
    const objects = [leaf('plain', 'text', {}, 20), leaf('block', 'text', { textMode: 'fb', blockWidth: 300 }, 100), leaf('code', 'qrcode', { rotation: 'R' }, 400)];
    const page = { objects, storedFormatPath: 'E:TAG.ZPL', storedFormatSlots: 'forms' as const };
    const variables = [{ id: 'v', name: 'field_1', fnNumber: 1, defaultValue: 'A1' }];
    const applied = importIntoDesign(generateMultiPageZPL(label, [page], variables), label, storedFormSlots({ label, pages: [page], variables }));
    expect(getAllLeaves(applied.pages[0]?.objects ?? []).map((o) => o.type)).toEqual(['text', 'text', 'qrcode']);
    expect(applied.variables.map((v) => [v.fnNumber, v.defaultValue])).toEqual([[1, 'A1']]);
    expect(applied.pages[0]?.storedFormatSlots).toBe('forms');
  });
});

describe('importZplText - printer-only commands', () => {
  it('marks ^LF as printer-only', () => {
    expect(importZplText('^XA^LF^XZ', 8).report.findings.map((f) => [f.kind, f.command, f.reason])).toEqual([['browserLimit', '^LF', 'printerOnly']]);
  });
});
