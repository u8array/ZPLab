// ZPL as a CodeMirror language, built on the core parser's tokenizer (prefix
// remaps, opaque payloads) so the editor never runs a second scanner.
import { NodeSet, NodeType, Parser, Tree, type Input, type PartialParse, type SyntaxNodeRef, type TreeFragment } from "@lezer/common";
import { styleTags, tags as t } from "@lezer/highlight";
import {
  defineLanguageFacet,
  ensureSyntaxTree,
  foldService,
  HighlightStyle,
  Language,
  languageDataProp,
  LanguageSupport,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import type { EditorState, Transaction, TransactionSpec } from "@codemirror/state";
import { applyPrefixRemap, PAYLOAD_CMDS, tokenize, type TokenizerChars } from "@zplab/core/lib/zplParser/helpers";
import { commandBoundaryAt, prefixCharsAt, spellPrefix } from "@zplab/core/lib/zplCanonicalPrefixes";
import type { FixPlace } from "./sourceDiagnostics";
import { pageSpansField } from "./zplCmPages";

// A ~DY/~DG payload can be megabytes on one line; folding keeps the editor
// responsive, and the read-only preview truncates at the same length.
export const MAX_LINE_RENDER = 2000;
export const FOLD_HEAD_CHARS = 40;

const BLOB_CMDS = new Set(["DY", "DG", "DB", "DT", "DU", "GF"]);
/** Prefix character plus the two-character code. */
const CMD_NAME_LEN = 3;
const PREFIX_LEN = 1;
const STRUCTURAL_CMDS = new Set(["XA", "XZ"]);

// CmdName vs TildeCmdName records the prefix kind, which the text alone loses under a ^CC/^CT remap.
const NODE_NAMES = ["Document", "Command", "FormatCmd", "CmdName", "TildeCmdName", "Number", "Flag", "Separator", "FieldData", "Comment", "Payload", "Text"] as const;
type NodeName = (typeof NODE_NAMES)[number];

const zplData = defineLanguageFacet();

const nodeSet = new NodeSet(
  NODE_NAMES.map((name, id) => NodeType.define({ id, name, top: name === "Document" })),
).extend(
  styleTags({
    FormatCmd: t.controlKeyword,
    "CmdName TildeCmdName": t.keyword,
    Number: t.number,
    Flag: t.atom,
    Separator: t.separator,
    FieldData: t.string,
    Payload: t.string,
    Comment: t.comment,
    Text: t.content,
  }),
  languageDataProp.add({ Document: zplData }),
);

// extend() re-creates the types, so they are read back from the set.
const TYPE = Object.fromEntries(nodeSet.types.map((t) => [t.name, t])) as Record<NodeName, NodeType>;
const leaf = (name: NodeName, length: number): Tree => new Tree(TYPE[name], [], [], length);

/** One named group per node kind inside a delimiter-free piece. */
const PIECE_RE = /(?<Text>\s+)|(?<Number>\d*\.\d+|\d+)|(?<Flag>[^\d\s]+)/g;

/** Parameter run split into separators, numbers, flags and whitespace; field data never reaches here.
 *  Split on the delimiter first, like the core parser, so a ^CD remap to `.` or a digit still separates. */
function paramNodes(run: string, delimiter: string, into: Tree[], positions: number[], base: number): void {
  let at = 0;
  for (const piece of run.split(delimiter)) {
    if (at > 0) {
      into.push(leaf("Separator", delimiter.length));
      positions.push(base + at - delimiter.length);
    }
    for (const m of piece.matchAll(PIECE_RE)) {
      const name = Object.keys(m.groups ?? {}).find((g) => m.groups?.[g] !== undefined) as NodeName;
      into.push(leaf(name, m[0].length));
      positions.push(base + at + m.index);
    }
    at += piece.length + delimiter.length;
  }
}

/** A parameter run longer than a line is pasted data: one foldable payload, with the
 *  surrounding whitespace kept out so the fold starts on the data's own line. */
function pastedRunNodes(run: string, into: Tree[], positions: number[], base: number): void {
  const lead = /^\s*/.exec(run)?.[0].length ?? 0;
  const tail = lead < run.length ? (/\s*$/.exec(run)?.[0].length ?? 0) : 0;
  if (lead > 0) {
    into.push(leaf("Text", lead));
    positions.push(base);
  }
  if (lead < run.length) {
    into.push(leaf("Payload", run.length - lead - tail));
    positions.push(base + lead);
  }
  if (tail > 0) {
    into.push(leaf("Text", tail));
    positions.push(base + run.length - tail);
  }
}

type ZplToken = ReturnType<typeof tokenize> extends Iterable<infer T> ? T : never;

/** Text parsed per advance(): a few milliseconds, so CodeMirror's work budget can preempt a big paste. */
const PARSE_CHUNK = 64 * 1024;

/** Full reparse from 0 in preemptible chunks; previous-tree fragments are not reused. */
class ZplParse implements PartialParse {
  parsedPos = 0;
  stoppedAt: number | null = null;
  private readonly children: Tree[] = [];
  private readonly positions: number[] = [];
  private readonly chars: TokenizerChars = { caretChar: "^", tildeChar: "~", delimiterChar: "," };
  private readonly tokens: Iterator<ZplToken>;
  private readonly text: string;
  private done = false;

  constructor(text: string) {
    this.text = text;
    this.tokens = tokenize(text, this.chars);
  }

  advance(): Tree | null {
    const chunkEnd = this.parsedPos + PARSE_CHUNK;
    while (!this.done) {
      const next = this.tokens.next();
      if (next.done) {
        this.pushText(this.text.length);
        this.done = true;
        break;
      }
      this.pushCommand(next.value);
      if (this.stoppedAt !== null && this.parsedPos >= this.stoppedAt) break;
      if (this.parsedPos >= chunkEnd) return null;
    }
    // Balanced: the fold gutter resolves every visible line, which is O(children) on a flat top node.
    return new Tree(TYPE.Document, this.children, this.positions, this.parsedPos).balance();
  }

  stopAt(pos: number): void {
    this.stoppedAt = pos;
  }

  private pushText(to: number): void {
    if (to > this.parsedPos) {
      this.children.push(leaf("Text", to - this.parsedPos));
      this.positions.push(this.parsedPos);
    }
    this.parsedPos = to;
  }

  private pushCommand(tok: ZplToken): void {
    this.pushText(tok.start);
    // A tilde ~XA/~XZ is a plain tilde command, not a format delimiter.
    const nameKind: NodeName = this.text[tok.start] === this.chars.tildeChar ? "TildeCmdName" : STRUCTURAL_CMDS.has(tok.cmd) ? "FormatCmd" : "CmdName";
    const kids: Tree[] = [leaf(nameKind, CMD_NAME_LEN)];
    const kidPos: number[] = [0];
    this.pushRest(tok, kids, kidPos);
    this.children.push(new Tree(TYPE.Command, kids, kidPos, tok.end - tok.start));
    this.positions.push(tok.start);
    applyPrefixRemap(this.chars, tok.cmd, tok.rest);
    this.parsedPos = tok.end;
  }

  /** The bytes after the name, as one opaque leaf or a parameter split, by command kind. */
  private pushRest(tok: ZplToken, kids: Tree[], kidPos: number[]): void {
    const restLen = tok.rest.length;
    if (restLen === 0) return;
    const opaque: NodeName | null = tok.cmd === "FX" ? "Comment" : PAYLOAD_CMDS.has(tok.cmd) ? "FieldData" : BLOB_CMDS.has(tok.cmd) ? "Payload" : null;
    if (opaque) {
      kids.push(leaf(opaque, restLen));
      kidPos.push(CMD_NAME_LEN);
    } else if (restLen > MAX_LINE_RENDER) {
      pastedRunNodes(tok.rest, kids, kidPos, CMD_NAME_LEN);
    } else {
      paramNodes(tok.rest, this.chars.delimiterChar, kids, kidPos, CMD_NAME_LEN);
    }
  }
}

export function buildZplTree(text: string): Tree {
  const parse = new ZplParse(text);
  for (;;) {
    const tree = parse.advance();
    if (tree) return tree;
  }
}

class ZplParser extends Parser {
  createParse(input: Input, _fragments: readonly TreeFragment[], ranges: readonly { from: number; to: number }[]): PartialParse {
    // CodeMirror passes no ranges of its own, so the parse covers the whole document.
    return new ZplParse(input.read(0, ranges[ranges.length - 1]?.to ?? input.length));
  }
}

const zplLanguage = new Language(zplData, new ZplParser(), [], "zpl");

/** Tailwind colour per token kind (see index.css theme tokens); shared with the read-only preview. */
export const zplHighlightStyle = HighlightStyle.define([
  { tag: t.controlKeyword, class: "text-accent font-semibold" },
  { tag: t.keyword, class: "text-accent font-medium" },
  { tag: t.string, class: "text-string" },
  { tag: t.comment, class: "text-muted italic" },
  { tag: t.number, class: "text-info" },
  { tag: t.atom, class: "text-text" },
  { tag: t.separator, class: "text-muted" },
  { tag: t.content, class: "text-muted" },
]);

/** Parse budget per caret move; a big paste may leave the tree short, and the caret feed then says null. */
const CARET_PARSE_MS = 20;
/** Inserts and folds are rare and must see the whole document, even a multi-megabyte one. */
const WHOLE_DOC_PARSE_MS = 5000;

/** The tree covering `pos`, parsing for at most `ms` first; the partial tree when the budget runs out. */
const treeUpTo = (state: EditorState, pos: number, ms: number): Tree => ensureSyntaxTree(state, pos, ms) ?? syntaxTree(state);

/** A node the editor folds on sight: an overlong payload, or raw data outside any command. */
const isBlob = (n: SyntaxNodeRef): boolean =>
  (n.name === "Payload" || (n.name === "Text" && n.node.parent?.name === "Document")) && n.to - n.from > MAX_LINE_RENDER;

export interface BlobRange {
  from: number;
  to: number;
}

/** Blobs touching [from, to]; the one tree walk the fold gutter and the auto-fold share. */
export function blobRanges(state: EditorState, from: number, to: number): BlobRange[] {
  const out: BlobRange[] = [];
  treeUpTo(state, to, WHOLE_DOC_PARSE_MS).iterate({
    from,
    to,
    enter: (n) => {
      // A short command cannot hold a blob; skipping it keeps the walk cheap.
      if (n.name === "Command" && n.to - n.from <= MAX_LINE_RENDER) return false;
      if (!isBlob(n)) return undefined;
      out.push({ from: n.from, to: n.to });
      return false;
    },
  });
  return out;
}

/** Fold for a blob starting on this line. CodeMirror's tree folding only yields
 *  nodes that cross the line end, so a mid-line blob needs this service. */
function blobFold(state: EditorState, lineStart: number, lineEnd: number): BlobRange | null {
  for (const blob of blobRanges(state, lineStart, lineEnd)) {
    // Only the line a blob starts on offers its fold, or every line it spans would.
    if (blob.from < lineStart) continue;
    // The head stays visible so the command is still recognisable; the range ends before the next command.
    const from = Math.min(blob.from + FOLD_HEAD_CHARS, lineEnd);
    if (from < blob.to) return { from, to: blob.to };
  }
  return null;
}

export function zpl(): LanguageSupport {
  return new LanguageSupport(zplLanguage, [syntaxHighlighting(zplHighlightStyle), foldService.of(blobFold), pageSpansField]);
}

export interface CursorCommand {
  /** `^LL` or `~JA`: the prefix kind the source used, normalised back from any ^CC/^CT remap. */
  id: string;
  /** Start offset, so a move between two commands of the same name still counts as a move. */
  from: number;
  /** Placed by a pointer gesture: the user asking again, unlike keyboard travel. */
  pointed: boolean;
}

/** The command under the caret, before the editor knows how the caret got there. */
export type CaretCommand = Omit<CursorCommand, "pointed">;

/** The same command, not merely the same name: two ^FO fields differ by offset. */
export function sameCursorCommand(a: CaretCommand | null, b: CaretCommand | null): boolean {
  return a === b || (a !== null && b !== null && a.id === b.id && a.from === b.from);
}

const NAME_NODES = new Set(["CmdName", "TildeCmdName", "FormatCmd"]);

/** A name token's canonical id and bare name: the prefix kind normalised back from any ^CC/^CT remap. */
function readCommandName(state: EditorState, token: SyntaxNodeRef): { id: string; name: string } {
  const name = state.doc.sliceString(token.from + PREFIX_LEN, token.to).toUpperCase();
  return { id: `${token.name === "TildeCmdName" ? "~" : "^"}${name}`, name };
}

/** The canonical id of a command's name node, or null for any other node. */
export function commandName(state: EditorState, node: SyntaxNodeRef | null): string | null {
  return node && NAME_NODES.has(node.name) ? readCommandName(state, node).id : null;
}

/** The command whose bytes surround `pos`, or null between commands; the command
 *  starting at the caret wins over the one ending there. */
export function commandAtCursor(state: EditorState, pos: number): CaretCommand | null {
  const tree = treeUpTo(state, pos, CARET_PARSE_MS);
  const commandOf = (side: -1 | 1) => {
    let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, side);
    while (node && node.name !== "Command") node = node.parent;
    return node;
  };
  const node = commandOf(1) ?? commandOf(-1);
  const name = node?.firstChild;
  if (!node || !name || !NAME_NODES.has(name.name)) return null;
  return { id: readCommandName(state, name).id, from: node.from };
}

/** A command name's canonical id and the token's span, prefix included. */
export interface CommandOccurrence {
  id: string;
  from: number;
  to: number;
}

function namesIn(state: EditorState, tree: Tree, from: number, to: number): CommandOccurrence[] {
  const out: CommandOccurrence[] = [];
  tree.iterate({
    from,
    to,
    enter: (n) => {
      if (!NAME_NODES.has(n.name)) return undefined;
      out.push({ id: readCommandName(state, n).id, from: n.from, to: n.to });
      return false;
    },
  });
  return out;
}

/** The live tree may end before the partner command, so the whole document is parsed. */
const wholeDocNames = (state: EditorState) => namesIn(state, treeUpTo(state, state.doc.length, WHOLE_DOC_PARSE_MS), 0, state.doc.length);

const structuralAt = (state: EditorState, id: "^XA" | "^XZ") => wholeDocNames(state).filter((c) => c.id === id);

/** Command names touching [from, to] on the tree parsed so far: a range past the parse
 *  budget yields nothing now, and the parser's next step revisits it. */
export function commandOccurrences(state: EditorState, from: number, to: number): CommandOccurrence[] {
  return namesIn(state, syntaxTree(state), from, to);
}

/** Positional: the page-th ^XZ of the live document (the export emits one block per page),
 *  else the last ^XZ, else null; goes stale if the user removes earlier blocks mid-session.
 *  Read from the tree, so a ^CC remap still finds it. */
export function formatCloseFor(state: EditorState, page: number): number | null {
  // Only the caret form closes a format; the core parser reports ~XZ as unknown.
  const closes = structuralAt(state, "^XZ").map((c) => c.from);
  return closes[page] ?? closes[closes.length - 1] ?? null;
}

/** Where a command for a page goes: before the last ^XZ of the page's span, else after the span's last text. */
function pageInsertPoint(state: EditorState, page: number): number {
  const span = state.field(pageSpansField).find((s) => s.page === page && s.from < s.to);
  if (!span) return formatCloseFor(state, page) ?? state.doc.length;
  const close = structuralAt(state, "^XZ").filter((c) => c.from >= span.from && c.to <= span.to).at(-1);
  return close?.from ?? span.from + state.doc.sliceString(span.from, span.to).trimEnd().length;
}

/** User-event tag of a catalog insert, so the editor can tell it from typing. */
export const CATALOG_USER_EVENT = "input.catalog";
/** A lint repair is not the user choosing a spot: the caret rules must not adopt it. */
export const LINTFIX_USER_EVENT = "input.lintfix";

/** A pointer gesture is the user asking for the command again, unlike typing or an
 *  arrow move, which also place the caret but must not disturb the reference panel. */
export function pointsAtCaret(tr: Transaction): boolean {
  return tr.isUserEvent("select.pointer");
}

/** Whether a transaction counts as the user choosing a spot for later inserts. */
export function placesCaret(tr: Transaction): boolean {
  if (tr.isUserEvent("select.pointer") || tr.isUserEvent("delete")) return true;
  // A keyboard range (select all) is not a spot; a Tab focus dispatches nothing and leaves the caret at 0.
  if (tr.isUserEvent("select") && tr.state.selection.main.empty) return true;
  // The catalog's own insert must not count, or a second insert glues onto the first.
  return tr.isUserEvent("input") && !tr.isUserEvent(CATALOG_USER_EVENT) && !tr.isUserEvent(LINTFIX_USER_EVENT);
}

/** The tree keeps only spelled names, so the head up to `pos` is replayed for the prefix in force. */
const spellAt = (state: EditorState, text: string, pos: number): string => spellPrefix(text, prefixCharsAt(state.doc.sliceString(0, pos)));

/** Transaction that inserts `command` at `place`, spelled with the prefix in force there, or an empty one when it already sits there.
 *  For `after` the data runs up to the next prefix, trailing whitespace included, so the lint's trimmed end would cut it short. */
export function fixInsertion(state: EditorState, command: string, place: FixPlace, from: number, to: number): TransactionSpec {
  const at =
    place === "after"
      ? to
      : place === "before"
        ? from
        : place === "closeFormat"
          ? (structuralAt(state, "^XA").find((c) => c.from >= to)?.from ?? state.doc.length)
          : (structuralAt(state, "^XZ").filter((c) => c.to <= from).at(-1)?.to ?? 0);
  const { pos, chars } = commandBoundaryAt(state.doc.toString(), at);
  const spelled = spellPrefix(command, chars);
  // The diagnostic outlives the first click by the reparse window, so a second click must not stack a copy.
  const before = state.doc.sliceString(0, pos).trimEnd().length;
  const already = wholeDocNames(state).some((c) => c.id === command && (c.from === pos || c.to === before));
  if (already) return { userEvent: LINTFIX_USER_EVENT };
  if (place === "after") return { changes: { from: pos, insert: spelled }, userEvent: LINTFIX_USER_EVENT };
  // The generator writes a format command on its own line.
  const lead = pos > 0 && state.doc.lineAt(pos).from !== pos ? state.lineBreak : "";
  const tail = pos < state.doc.length ? state.lineBreak : "";
  // A line break is one document position whatever the separator's length.
  const anchor = pos + (lead ? 1 : 0) + spelled.length;
  return { changes: { from: pos, insert: `${lead}${spelled}${tail}` }, selection: { anchor }, scrollIntoView: true, userEvent: LINTFIX_USER_EVENT };
}

/** Where a catalog insert goes: the user's caret, or a page's block. */
export type InsertTarget = "caret" | { page: number };

/** Transaction that inserts a command at the selection or before the ^XZ of the page's block. */
export function commandInsertion(state: EditorState, text: string, target: InsertTarget): TransactionSpec {
  if (target === "caret") {
    const spelled = spellAt(state, text, state.selection.main.from);
    return { ...state.replaceSelection(spelled), userEvent: CATALOG_USER_EVENT, scrollIntoView: true };
  }
  const at = pageInsertPoint(state, target.page);
  const spelled = spellAt(state, text, at);
  const line = state.doc.lineAt(at);
  const lead = at > 0 && line.from !== at ? state.lineBreak : "";
  return {
    changes: { from: at, insert: `${lead}${spelled}${line.to === at ? "" : state.lineBreak}` },
    // A line break is one document position whatever the separator's length.
    selection: { anchor: at + (lead ? 1 : 0) + spelled.length },
    userEvent: CATALOG_USER_EVENT,
    scrollIntoView: true,
  };
}
