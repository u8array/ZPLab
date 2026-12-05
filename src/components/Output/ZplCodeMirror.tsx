import { useEffect, useImperativeHandle, useRef, useState, type Ref, type RefObject } from 'react';
import {
  EditorView,
  Decoration,
  GutterMarker,
  gutterLineClass,
  keymap,
  lineNumbers,
  placeholder,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { Annotation, Compartment, EditorSelection, EditorState, RangeSetBuilder, Transaction, type Extension, type RangeSet, type StateEffect } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { codeFolding, foldable, foldGutter, foldKeymap, foldEffect, foldedRanges } from '@codemirror/language';
import { setDiagnostics, diagnosticCount, forEachDiagnostic, lintKeymap, type Diagnostic } from '@codemirror/lint';
import type { SourceLint } from '../../lib/sourceDiagnostics';
import type { LineRange } from '../../lib/emitSpanHighlight';
import { zpl, blobRanges, commandAtCursor, commandInsertion, placesCaret, pointsAtCaret, sameCursorCommand, type CaretCommand, type CursorCommand } from '../../lib/zplLanguage';
import { toDiagnostic } from '../../lib/zplCmLint';
import { hideSidecarsExt, visibleLineNumber } from '../../lib/zplCmSidecars';
import { commandMarksExt } from '../../lib/zplCmCommandMarks';
import { blankFieldsExt } from '../../lib/zplCmBlankFields';
import { crlfIndex, isPureCrlf, minimalSplice, toDocPos } from '../../lib/sourceOffsets';
import { docPageSpans, pageAt, pageSpansField, samePageSpans, setPageSpans } from '../../lib/zplCmPages';
import type { SourceSpan } from '@zplab/core/lib/zplParser/types';

// Text.toString() always joins with LF; only sliceString honours the
// lineSeparator facet, and the store buffer must get the original separators.
const docText = (state: EditorState): string =>
  state.doc.sliceString(0, state.doc.length, state.lineBreak);

// Marks prop-sync dispatches: they must not echo through onChange (which
// would start an edit session) nor land in the undo history.
const propSync = Annotation.define<boolean>();

function isFolded(state: EditorState, from: number, to: number): boolean {
  let hit = false;
  foldedRanges(state).between(from, to, (f, t) => {
    if (f === from && t === to) hit = true;
  });
  return hit;
}

function blobFoldEffects(state: EditorState, from: number, to: number): StateEffect<unknown>[] {
  const effects: StateEffect<unknown>[] = [];
  const seen = new Set<number>();
  for (const blob of blobRanges(state, from, to)) {
    const line = state.doc.lineAt(blob.from);
    if (seen.has(line.from)) continue;
    seen.add(line.from);
    const fold = foldable(state, line.from, line.to);
    if (fold && !isFolded(state, fold.from, fold.to)) effects.push(foldEffect.of(fold));
  }
  return effects;
}

/** Folds for blobs a change just made foldable: only where no blob existed before,
 *  so typing inside a deliberately unfolded blob never re-folds it. */
function foldsForInsertedBlobs(u: ViewUpdate): StateEffect<unknown>[] {
  const effects: StateEffect<unknown>[] = [];
  u.changes.iterChanges((fromA, toA, fromB, toB) => {
    if (blobRanges(u.startState, fromA, toA).length > 0) return;
    effects.push(...blobFoldEffects(u.state, fromB, toB));
  });
  return effects;
}

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'transparent', fontSize: '12px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.625' },
  '.cm-content': { caretColor: 'currentColor', padding: '8px 0' },
  '.cm-line': { padding: '0 12px' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--color-muted)', paddingLeft: '3px' },
  '.cm-zplPageSeam, .cm-zplPageSeamGutter': {
    backgroundImage: 'repeating-linear-gradient(to right, color-mix(in srgb, var(--color-text) 40%, transparent) 0 4px, transparent 4px 8px)',
    backgroundSize: '100% 1px',
    backgroundRepeat: 'no-repeat',
  },
  '.cm-lineNumbers .cm-zplPageGutter': { color: 'var(--color-text)', boxShadow: 'inset 2px 0 0 var(--color-accent)' },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-zplSelectedLine': {
    backgroundColor: 'color-mix(in srgb, var(--color-accent) 14%, transparent)',
  },
  // An outline, not a fill: the glyphs are accent-coloured themselves, and a fill would
  // paint over the selection layer and the lint underline on the same token.
  '.cm-zplCommandMatch': {
    outline: '1px solid color-mix(in srgb, var(--color-accent) 70%, transparent)',
    outlineOffset: '-1px',
    borderRadius: '2px',
  },
  '.cm-zplBlankHint': { opacity: '0.45', fontStyle: 'italic', userSelect: 'none', WebkitUserSelect: 'none' },
  // CM's base theme paints the tooltip for a light host (no `dark` declared
  // here), and the pane itself is surface-2: without the app's token plus
  // elevation the popup reads as text pasted onto the code.
  '.cm-tooltip': {
    backgroundColor: 'var(--color-surface)',
    border: '1px solid var(--color-border)',
    borderRadius: '4px',
    boxShadow: '0 8px 24px rgb(0 0 0 / 0.35)',
    color: 'var(--color-text)',
  },
  '.cm-diagnostic': { color: 'var(--color-text)' },
});

/** Whether the editor already shows exactly these marks, in this order. Actions
 *  need no compare: message and repair both follow from the finding's kind. */
function sameDiagnostics(state: EditorState, next: readonly Diagnostic[]): boolean {
  let i = 0;
  let same = true;
  forEachDiagnostic(state, (d, from, to) => {
    const n = next[i++];
    if (!n || n.from !== from || n.to !== to || n.severity !== d.severity || n.message !== d.message) {
      same = false;
    }
  });
  return same && i === next.length;
}

function highlightDecorations(state: EditorState, lines: ReadonlySet<number>): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const idx of [...lines].sort((a, b) => a - b)) {
    if (idx < 0 || idx >= state.doc.lines) continue;
    builder.add(
      state.doc.line(idx + 1).from,
      state.doc.line(idx + 1).from,
      Decoration.line({ class: 'cm-zplSelectedLine' }),
    );
  }
  return builder.finish();
}

const pageGutterMark = new (class extends GutterMarker {
  elementClass = 'cm-zplPageGutter';
})();

function pageGutter(state: EditorState, lines: LineRange | null): RangeSet<GutterMarker> {
  const builder = new RangeSetBuilder<GutterMarker>();
  if (lines) {
    for (let idx = Math.max(0, lines.first); idx <= lines.last && idx < state.doc.lines; idx++) {
      const from = state.doc.line(idx + 1).from;
      builder.add(from, from, pageGutterMark);
    }
  }
  return builder.finish();
}

const pageSeamMark = new (class extends GutterMarker {
  elementClass = 'cm-zplPageSeamGutter';
})();

/** The first line of every page after the first. */
function seamStarts(state: EditorState): number[] {
  const starts = state
    .field(pageSpansField)
    .filter((s) => s.page > 0 && s.from < s.to)
    .map((s) => state.doc.lineAt(s.from).from);
  return [...new Set(starts)].sort((a, b) => a - b);
}

const pageSeamExt = [
  EditorView.decorations.compute([pageSpansField], (state) => {
    const builder = new RangeSetBuilder<Decoration>();
    for (const from of seamStarts(state)) builder.add(from, from, Decoration.line({ class: 'cm-zplPageSeam' }));
    return builder.finish();
  }),
  gutterLineClass.compute([pageSpansField], (state) => {
    const builder = new RangeSetBuilder<GutterMarker>();
    for (const from of seamStarts(state)) builder.add(from, from, pageSeamMark);
    return builder.finish();
  }),
];

const NO_LINES: ReadonlySet<number> = new Set();

// Compartment payloads built in ONE place each, so mount and reconfigure
// cannot silently drift apart.
const readOnlyExt = (ro: boolean) => [EditorState.readOnly.of(ro), EditorView.editable.of(!ro)];
const highlightExt = (lines: ReadonlySet<number>) =>
  EditorView.decorations.of((v) => highlightDecorations(v.state, lines));
const pageExt = (lines: LineRange | null) => gutterLineClass.compute(['doc'], (state) => pageGutter(state, lines));
// One compartment: the three strings change together, on a locale switch or the preview lock.
const localeExt = (ariaLabel: string, placeholderText: string, blankFieldHint: string | undefined) => [
  EditorView.contentAttributes.of({ 'aria-label': ariaLabel }),
  placeholder(placeholderText),
  blankFieldsExt(blankFieldHint),
];

function useCompartmentSync<T>(viewRef: RefObject<EditorView | null>, compartment: Compartment, build: (value: T) => Extension, value: T): void {
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: compartment.reconfigure(build(value)) });
  }, [viewRef, compartment, build, value]);
}

/** Whether the user's caret counts, and the command last reported for it; one state for inserts and the panel. */
interface CaretState {
  placed: boolean;
  reported: CaretCommand | null;
}

type CursorReport = ((cmd: CursorCommand | null) => void) | undefined;

/** Re-armed by the next selection; the panel is told there is no command. */
function forgetCaret(caret: CaretState, report: CursorReport): void {
  caret.placed = false;
  if (caret.reported === null) return;
  caret.reported = null;
  report?.(null);
}

function trackCaret(u: ViewUpdate, caret: CaretState, report: CursorReport): void {
  // The stored offset follows the edit, or typing in front of the caret's command
  // would read as a move to another one.
  if (u.docChanged && caret.reported !== null) {
    caret.reported = { ...caret.reported, from: u.changes.mapPos(caret.reported.from, 1) };
  }
  for (const tr of u.transactions) {
    if (tr.annotation(propSync)) {
      // A regenerated export that overwrote the caret's spot maps it anywhere, mid-command included.
      const { from, to } = tr.startState.selection.main;
      if (tr.changes.touchesRange(from, to)) forgetCaret(caret, report);
    } else if (placesCaret(tr)) {
      caret.placed = true;
    }
  }
}

/** The page an empty caret sits on. A range is on no page. */
function caretPage(state: EditorState): number | null {
  const { empty, head } = state.selection.main;
  return empty ? pageAt(state.field(pageSpansField), head) : null;
}

/** Reports the caret's page when it differs from `drawnPage`. */
function followCaret(state: EditorState, drawnPage: number, report: ((page: number) => void) | undefined): void {
  if (!report) return;
  const page = caretPage(state);
  // The drawn page is not reported: a page switch that changes nothing still writes the session.
  if (page !== null && page !== drawnPage) report(page);
}

export interface ZplCodeMirrorHandle {
  focus(): void;
  hasFocus(): boolean;
  /** See commandInsertion. */
  insertCommand(text: string): void;
}

/** CodeMirror host for the source pane: shared-tokenizer colouring, auto-folded
 *  payload blobs. A bare \r has no CM representation, so the first edit
 *  normalizes it to \n; an untouched buffer stays byte-identical. */
export default function ZplCodeMirror({
  value,
  onChange,
  ariaLabel,
  placeholderText,
  blankFieldHint,
  readOnly = false,
  highlightLines = NO_LINES,
  pageLines = null,
  historyEpoch = 0,
  diagnostics = null,
  hideSidecars = false,
  insertPage = 0,
  pageSpans = null,
  catalogRow = null,
  onCursorCommand,
  onCursorPage,
  onEscape,
  ref,
}: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  /** Shown while the doc is empty (authoring a label from scratch). */
  placeholderText: string;
  /** Inlay label on every empty ^FD or ^FV slot, none when absent. */
  blankFieldHint?: string;
  readOnly?: boolean;
  /** 0-based doc lines tinted as the canvas selection's emitted source. */
  highlightLines?: ReadonlySet<number>;
  /** 0-based doc lines of the current page's block, marked and scrolled to on a page switch. */
  pageLines?: LineRange | null;
  /** Bumping clears the undo history (minimal-splice syncs keep old events
   *  mappable, so without this an undo could resurrect a closed session). */
  historyEpoch?: number;
  /** Framework-neutral lints in STRING offsets of `value`; converted here.
   *  `null` keeps the previous set, live-mapped through edits. */
  diagnostics?: readonly SourceLint[] | null;
  /** See hideSidecarsExt. */
  hideSidecars?: boolean;
  /** The drawn page. Its block takes an insert while no caret is placed, and a switch away from the caret's page forgets the caret. */
  insertPage?: number;
  /** The stretch of `value` each page was parsed from, in string offsets. `null` keeps the previous set, live-mapped through edits. */
  pageSpans?: readonly SourceSpan[] | null;
  /** Reports a caret on another page than `insertPage`. */
  onCursorPage?: (page: number) => void;
  /** Catalog row whose occurrences are marked in the text, in any of its spellings. */
  catalogRow?: string | null;
  /** Command under the caret, reported whenever it changes. */
  onCursorCommand?: (cmd: CursorCommand | null) => void;
  /** First claim on Escape, ahead of the editor's own and the session's. True when it took the key. */
  onEscape?: () => boolean;
  ref?: Ref<ZplCodeMirrorHandle>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onCursorRef = useRef(onCursorCommand);
  const onEscapeRef = useRef(onEscape);
  const onCursorPageRef = useRef(onCursorPage);
  const caret = useRef<CaretState>({ placed: false, reported: null });
  const insertPageRef = useRef(insertPage);
  useEffect(() => {
    onChangeRef.current = onChange;
    onCursorRef.current = onCursorCommand;
    onEscapeRef.current = onEscape;
    onCursorPageRef.current = onCursorPage;
    insertPageRef.current = insertPage;
  });
  const lastEmitted = useRef(value);
  const [localeCompartment] = useState(() => new Compartment());
  const [readOnlyCompartment] = useState(() => new Compartment());
  const [highlightCompartment] = useState(() => new Compartment());
  const [pageCompartment] = useState(() => new Compartment());
  const [historyCompartment] = useState(() => new Compartment());
  const [sidecarCompartment] = useState(() => new Compartment());
  const [commandMarksCompartment] = useState(() => new Compartment());

  useImperativeHandle(
    ref,
    () => ({
      focus: () => viewRef.current?.focus(),
      hasFocus: () => viewRef.current?.hasFocus ?? false,
      insertCommand: (text) => {
        const view = viewRef.current;
        if (!view || view.state.readOnly) return;
        view.dispatch(commandInsertion(view.state, text, caret.current.placed ? 'caret' : { page: insertPageRef.current }));
        view.focus();
      },
    }),
    [],
  );

  useEffect(() => {
    if (!host.current) return;
    const crlf = isPureCrlf(value);
    const state = EditorState.create({
      doc: value,
      extensions: [
        ...(crlf ? [EditorState.lineSeparator.of('\r\n')] : []),
        lineNumbers({ formatNumber: (n, state) => String(visibleLineNumber(state, n)) }),
        historyCompartment.of(history()),
        zpl(),
        codeFolding(),
        foldGutter(),
        theme,
        readOnlyCompartment.of(readOnlyExt(readOnly)),
        highlightCompartment.of(highlightExt(highlightLines)),
        pageCompartment.of(pageExt(pageLines)),
        pageSeamExt,
        sidecarCompartment.of(hideSidecarsExt(hideSidecars)),
        commandMarksCompartment.of(commandMarksExt(catalogRow)),
        localeCompartment.of(localeExt(ariaLabel, placeholderText, blankFieldHint)),
        // lintKeymap opens the diagnostics panel, the keyboard's only route to a repair action.
        keymap.of([{ key: 'Escape', run: () => onEscapeRef.current?.() ?? false }, ...defaultKeymap, ...historyKeymap, ...foldKeymap, ...lintKeymap]),
        EditorView.updateListener.of((u) => {
          trackCaret(u, caret.current, onCursorRef.current);
          // Only a transaction that set a selection can report. A synced doc change
          // remaps the stored offset above and reports nothing. A pointer gesture
          // reports even the same command, so the panel hears the user ask again.
          if (u.selectionSet) {
            const cmd = commandAtCursor(u.state, u.state.selection.main.head);
            const pointed = u.transactions.some(pointsAtCaret);
            if (pointed || !sameCursorCommand(cmd, caret.current.reported)) {
              caret.current.reported = cmd;
              onCursorRef.current?.(cmd && { ...cmd, pointed });
            }
          }
          if (u.docChanged || u.selectionSet) followCaret(u.state, insertPageRef.current, onCursorPageRef.current);
          if (!u.docChanged) return;
          const synced = u.transactions.some((tr) => tr.annotation(propSync));
          if (!synced) {
            const text = docText(u.state);
            lastEmitted.current = text;
            onChangeRef.current(text);
          }
          // Syncs included: the export regenerates per drag frame, so a deliberately unfolded blob must not snap shut.
          const folds = foldsForInsertedBlobs(u);
          if (folds.length > 0) {
            // CodeMirror forbids dispatching from inside an update listener.
            setTimeout(() => {
              if (viewRef.current === u.view) u.view.dispatch({ effects: folds });
            }, 0);
          }
        }),
      ],
    });
    const view = new EditorView({ parent: host.current, state });
    viewRef.current = view;
    // A remount (line-ending key) starts with no caret; the parent must not keep the old one.
    caret.current = { placed: false, reported: null };
    onCursorRef.current?.(null);
    // Fold the payload blobs up front; foldService alone only powers the gutter.
    const folds = blobFoldEffects(view.state, 0, view.state.doc.length);
    if (folds.length > 0) view.dispatch({ effects: folds });
    return () => {
      viewRef.current = null;
      view.destroy();
    };
    // Mount-once: doc changes flow through the sync effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live, so a mid-session locale switch reaches label and placeholder.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: localeCompartment.reconfigure(localeExt(ariaLabel, placeholderText, blankFieldHint)),
    });
  }, [ariaLabel, placeholderText, blankFieldHint, localeCompartment]);

  const mountEpoch = useRef(historyEpoch);
  useEffect(() => {
    const view = viewRef.current;
    if (!view || historyEpoch === mountEpoch.current) return;
    mountEpoch.current = historyEpoch;
    // Removing the extension destroys its state field; re-adding starts fresh.
    view.dispatch({ effects: historyCompartment.reconfigure([]) });
    view.dispatch({ effects: historyCompartment.reconfigure(history()) });
  }, [historyEpoch, historyCompartment]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    // Echo guard doubling as a cheap identity check on multi-MB buffers: the
    // doc already holds this text (mount value or its own last emit).
    if (value === lastEmitted.current) return;
    // Unconditionally, or a doc-equal value (bare-\r normalization) leaves a
    // stale guard that later short-circuits a real sync.
    lastEmitted.current = value;
    const old = docText(view.state);
    if (old !== value) {
      // Minimal splice, not a full replace: folds, selection and scroll then
      // survive by mapping (a live resize regenerates the export per frame).
      view.dispatch({
        changes: minimalSplice(old, value, view.state.lineBreak),
        // Undo must not reach back into synced exports.
        annotations: [propSync.of(true), Transaction.addToHistory.of(false)],
      });
    }
  }, [value]);

  // After the value sync, so positions land on the fresh doc. Counting CRLFs
  // is facet-independent: CM collapses each to ONE position either way.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || diagnostics == null) return;
    const lints = diagnostics;
    // Dispatching installs lint's extensions and rebuilds the CRLF index, so
    // a clean buffer (the common case) must not pay for an empty set.
    if (lints.length === 0 && diagnosticCount(view.state) === 0) return;
    const crlfIdx = crlfIndex(value);
    const clampedDocPos = (offset: number): number => Math.min(toDocPos(crlfIdx, offset), view.state.doc.length);
    const mapped = lints.map((d) => toDiagnostic(d, clampedDocPos));
    // Compared against what the editor HOLDS: a lagging build is skipped and
    // CM maps its marks through edits, so a remembered key would go stale.
    // Re-dispatching an unchanged set closes an open tooltip under the pointer.
    if (sameDiagnostics(view.state, mapped)) return;
    view.dispatch(setDiagnostics(view.state, mapped));
  }, [diagnostics, value]);

  // After the value sync, so the offsets convert against the text the doc now holds.
  const following = onCursorPage !== undefined;
  const shown = useRef({ insertPage: null as number | null, following });
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const prev = shown.current;
    shown.current = { insertPage, following };
    const next = pageSpans && docPageSpans(pageSpans, value);
    const fresh = next !== null && !samePageSpans(view.state.field(pageSpansField), next);
    if (next && fresh) view.dispatch({ effects: setPageSpans.of(next) });
    const page = caret.current.placed ? caretPage(view.state) : null;
    // A caret that drove the page switch is on the drawn page and is kept.
    // A caret a fresh parse puts on another page is kept too, since the report below moves the drawn page to it.
    const kept = page === insertPage || (fresh && page !== null);
    if (prev.insertPage !== insertPage && !kept) forgetCaret(caret.current, onCursorRef.current);
    // A fresh parse can move the caret's page under a placed caret.
    // The keystroke that starts a session reports before the session exists, so its report is made here.
    if (caret.current.placed && (fresh || (following && !prev.following))) followCaret(view.state, insertPage, onCursorPageRef.current);
  }, [pageSpans, value, insertPage, following]);

  useCompartmentSync(viewRef, readOnlyCompartment, readOnlyExt, readOnly);
  useCompartmentSync(viewRef, sidecarCompartment, hideSidecarsExt, hideSidecars);
  useCompartmentSync(viewRef, commandMarksCompartment, commandMarksExt, catalogRow);

  // After the value sync above, so line positions resolve on the fresh doc.
  // Compared by CONTENT: the producer hands a fresh Set per model change, and
  // reacting to identity re-scrolled the pane every drag/resize frame.
  const shownLines = useRef<ReadonlySet<number>>(NO_LINES);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const prev = shownLines.current;
    if (prev.size === highlightLines.size && [...highlightLines].every((l) => prev.has(l))) return;
    shownLines.current = highlightLines;
    const effects: StateEffect<unknown>[] = [highlightCompartment.reconfigure(highlightExt(highlightLines))];
    const first = highlightLines.size ? Math.min(...highlightLines) : null;
    if (first !== null && first < view.state.doc.lines) {
      // Nearest, not center: a selection click shouldn't yank a visible pane around.
      effects.push(EditorView.scrollIntoView(view.state.doc.line(first + 1).from, { y: 'nearest' }));
    }
    view.dispatch({ effects });
  }, [highlightLines, highlightCompartment]);

  // The range moves with every edit, so only a page switch scrolls.
  const shownPage = useRef<{ lines: LineRange | null; page: number | null }>({ lines: null, page: null });
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const prev = shownPage.current;
    const sameLines = prev.lines?.first === pageLines?.first && prev.lines?.last === pageLines?.last;
    const switched = prev.page !== insertPage;
    if (sameLines && !switched) return;
    // A switch without a block to show scrolls once the block is back.
    shownPage.current = { lines: pageLines, page: pageLines ? insertPage : prev.page };
    const effects: StateEffect<unknown>[] = sameLines ? [] : [pageCompartment.reconfigure(pageExt(pageLines))];
    // A selection made with the switch scrolls to its own lines.
    if (switched && pageLines && highlightLines.size === 0 && pageLines.first < view.state.doc.lines) {
      const doc = view.state.doc;
      // The head sits on the block's first line, so a block taller than the pane shows its start.
      const block = EditorSelection.range(doc.line(Math.min(pageLines.last, doc.lines - 1) + 1).to, doc.line(pageLines.first + 1).from);
      effects.push(EditorView.scrollIntoView(block, { y: 'nearest' }));
    }
    if (effects.length > 0) view.dispatch({ effects });
  }, [pageLines, insertPage, pageCompartment, highlightLines]);

  // isEditableTarget's contract; on the HOST because focus/clicks can land
  // outside .cm-content (see the marker's JSDoc in lib/dom.ts).
  return <div ref={host} data-text-surface className="flex-1 min-h-0 overflow-hidden" />;
}
