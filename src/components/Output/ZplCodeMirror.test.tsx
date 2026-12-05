// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, act, fireEvent, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import type { Diagnostic } from "@codemirror/lint";
import { cursorCharRight, deleteCharBackward, deleteCharForward } from "@codemirror/commands";
import { foldedRanges, unfoldEffect } from "@codemirror/language";
import { sidecarRanges, stripSidecarComments } from "@zplab/core/lib/zplLabelMeta";
import { createRef } from "react";
import ZplCodeMirror, { type ZplCodeMirrorHandle } from "./ZplCodeMirror";
import { isEditableTarget } from "../../lib/dom";

afterEach(cleanup);

describe("ZplCodeMirror cursor reports", () => {
  const mount = () => {
    const onCursorCommand = vi.fn();
    const { container } = render(
      <ZplCodeMirror value={"^XA\n^FO10,10^FS\n^FO20,20^FS\n^XZ"} onChange={vi.fn()} onCursorCommand={onCursorCommand} ariaLabel="zpl" placeholderText="ph" />,
    );
    // Mounting reports the caret-less state once, so the cases count only what follows.
    onCursorCommand.mockClear();
    return { view: EditorView.findFromDOM(container as HTMLElement)!, onCursorCommand };
  };

  it("reports a move between two commands of the same name", () => {
    const { view, onCursorCommand } = mount();
    act(() => view.dispatch({ selection: { anchor: 6 }, userEvent: "select.pointer" }));
    act(() => view.dispatch({ selection: { anchor: 18 }, userEvent: "select.pointer" }));
    expect(onCursorCommand.mock.calls.map(([c]) => c)).toEqual([
      { id: "^FO", from: 4, pointed: true },
      { id: "^FO", from: 16, pointed: true },
    ]);
  });

  it("reports again when the pointer re-places the caret in the same command", () => {
    // A click is the user asking again, so the panel can return from its empty state.
    const { view, onCursorCommand } = mount();
    act(() => view.dispatch({ selection: { anchor: 6 }, userEvent: "select.pointer" }));
    act(() => view.dispatch({ selection: { anchor: 8 }, userEvent: "select.pointer" }));
    expect(onCursorCommand).toHaveBeenCalledTimes(2);
  });

  it("stays silent on a keyboard move within the command", () => {
    const { view, onCursorCommand } = mount();
    act(() => view.dispatch({ selection: { anchor: 6 }, userEvent: "select.pointer" }));
    act(() => view.dispatch({ selection: { anchor: 8 }, userEvent: "select" }));
    expect(onCursorCommand).toHaveBeenCalledTimes(1);
  });

  it("stays silent while typing in front of the command the caret sits on", () => {
    // Pins the offset mapping: compared raw, the shifted start would count as a move.
    const { view, onCursorCommand } = mount();
    act(() => view.dispatch({ selection: { anchor: 16 }, userEvent: "select.pointer" }));
    act(() => view.dispatch({ changes: { from: 16, insert: " " }, selection: { anchor: 17 }, userEvent: "input.type" }));
    expect(onCursorCommand).toHaveBeenCalledTimes(1);
  });
});

describe("ZplCodeMirror command marks", () => {
  const marks = (container: HTMLElement) => [...container.querySelectorAll(".cm-zplCommandMatch")].map((m) => m.textContent);
  const mount = (catalogRow: string | null) => {
    const props = { value: "^XA\n^FO10,10^FS\n^FO20,20^FS\n^HL~HL^ABN,20^BON^QQ\n^XZ", onChange: vi.fn(), ariaLabel: "zpl", placeholderText: "ph" };
    const { container, rerender } = render(<ZplCodeMirror {...props} catalogRow={catalogRow} />);
    return { container, show: (row: string | null) => rerender(<ZplCodeMirror {...props} catalogRow={row} />) };
  };

  it("marks every occurrence of the shown row, twins included, and follows the prop", () => {
    const { container, show } = mount("^FO");
    expect(marks(container)).toEqual(["^FO", "^FO"]);
    show("^HL");
    expect(marks(container)).toEqual(["^HL", "~HL"]);
    show("~HL");
    expect(marks(container)).toEqual(["^HL", "~HL"]);
    show(null);
    expect(marks(container)).toEqual([]);
  });

  it("marks a device font on the ^A row and an alias spelling on its row, and nothing for a row the catalog lacks", () => {
    const { container, show } = mount("^A");
    expect(marks(container)).toEqual(["^AB"]);
    show("^B0");
    expect(marks(container)).toEqual(["^BO"]);
    show("^QQ");
    expect(marks(container)).toEqual([]);
  });

  it("builds marks for the viewport only", () => {
    // The far occurrence sits beyond any plausible viewport, so the assertion pins the range loop, not the layout.
    const far = "^FS" + "\n".repeat(100000) + "^FO9,9^FS";
    const { container } = render(
      <ZplCodeMirror value={"^XA\n^FO1,1" + far} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" catalogRow="^FO" />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    const marked: number[] = [];
    for (const deco of view.state.facet(EditorView.decorations)) {
      (typeof deco === "function" ? deco(view) : deco).between(0, view.state.doc.length, (from, _to, value) => {
        if (value.spec.class === "cm-zplCommandMatch") marked.push(from);
      });
    }
    expect(marked).toEqual([4]);
  });

  it("keeps the marks in step with the text", () => {
    const { container } = mount("^FO");
    const view = EditorView.findFromDOM(container)!;
    act(() => view.dispatch({ changes: { from: 4, insert: "^FO5,5^FS\n" }, userEvent: "input.type" }));
    expect(marks(container)).toEqual(["^FO", "^FO", "^FO"]);
  });
});

describe("ZplCodeMirror keyboard surface", () => {
  it("lets Escape through when no one claims it", () => {
    const { container } = render(<ZplCodeMirror value={"^XA\n^XZ"} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" />);
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    expect(fireEvent.keyDown(view.contentDOM, { key: "Escape" })).toBe(true);
  });

  it("reads as an editable target from every real focus/click node", () => {
    // Keys from the read-only scroller or the gutter must never fall
    // through to canvas handlers.
    const { container } = render(
      <ZplCodeMirror value={"^XA\n^XZ"} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" readOnly />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement);
    expect(view).not.toBeNull();
    expect(isEditableTarget(view!.scrollDOM as HTMLElement)).toBe(true);
    const gutter = view!.dom.querySelector<HTMLElement>(".cm-gutters");
    expect(gutter).not.toBeNull();
    expect(isEditableTarget(gutter)).toBe(true);
  });
});

describe("ZplCodeMirror caret across syncs", () => {
  const mount = (value: string, insertPage = 0) => {
    const changes: string[] = [];
    const onChange = (v: string) => changes.push(v);
    const ref = createRef<ZplCodeMirrorHandle>();
    const r = render(<ZplCodeMirror ref={ref} value={value} onChange={onChange} ariaLabel="zpl" placeholderText="ph" insertPage={insertPage} />);
    const view = EditorView.findFromDOM(r.container as HTMLElement)!;
    const placeCaretAt = (needle: string) => {
      const pos = view.state.doc.toString().indexOf(needle);
      act(() => {
        view.focus();
        view.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" });
      });
      return pos;
    };
    const rerender = (next: string, page = insertPage) =>
      r.rerender(<ZplCodeMirror ref={ref} value={next} onChange={onChange} ariaLabel="zpl" placeholderText="ph" insertPage={page} />);
    return { view, ref, changes, placeCaretAt, rerender };
  };

  it("keeps a placed caret through a CRLF prop sync and inserts there", () => {
    const { view, ref, changes, placeCaretAt, rerender } = mount("^XA\r\n^FO10,10^FS\r\n^XZ");
    const pos = placeCaretAt("^FS");
    rerender("^XA\r\n^FO20,10^FS\r\n^XZ");
    expect(view.state.selection.main.head).toBe(pos);
    act(() => ref.current!.insertCommand("^LL"));
    expect(changes.at(-1)).toBe("^XA\r\n^FO20,10^LL^FS\r\n^XZ");
  });

  it("forgets a caret whose spot a sync overwrote, so the insert goes to the block instead", () => {
    const { ref, changes, placeCaretAt, rerender } = mount("^XA\n^FO1,1^FDa^FS\n^FO2,2^FDb^FS\n^XZ");
    placeCaretAt("^FDb");
    // The canvas deleted the second object; the minimal splice maps the old caret somewhere inside ^XZ.
    rerender("^XA\n^FO1,1^FDa^FS\n^XZ");
    act(() => ref.current!.insertCommand("^LL"));
    expect(changes.at(-1)).toBe("^XA\n^FO1,1^FDa^FS\n^LL\n^XZ");
  });

  it("leaves a deliberately unfolded blob open across a sync elsewhere", async () => {
    const blob = "~DYE:X.GRF,B,G,1,," + "F".repeat(2500);
    const { view, rerender } = mount(`^XA\n${blob}\n^FO10,10^FS\n^XZ`);
    const folded = () => {
      const out: { from: number; to: number }[] = [];
      foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => {
        out.push({ from, to });
      });
      return out;
    };
    const first = folded()[0];
    if (!first) throw new Error("the blob was not auto-folded at mount");
    act(() => view.dispatch({ effects: unfoldEffect.of(first) }));
    expect(folded()).toHaveLength(0);
    rerender(`^XA\n${blob}\n^FO20,20^FS\n^XZ`);
    // Fold effects of a sync are dispatched a tick later.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(folded()).toHaveLength(0);
  });

  it("forgets the caret when the insert page changes", () => {
    const doc = "^XA\r\n^FDa^FS\r\n^XZ\r\n^XA\r\n^FDb^FS\r\n^XZ";
    const { ref, changes, placeCaretAt, rerender } = mount(doc);
    placeCaretAt("^FDa");
    rerender(doc, 1);
    act(() => ref.current!.insertCommand("^LL"));
    expect(changes.at(-1)).toBe("^XA\r\n^FDa^FS\r\n^XZ\r\n^XA\r\n^FDb^FS\r\n^LL\r\n^XZ");
  });
});

describe("ZplCodeMirror line separators", () => {
  it("mounts a CRLF buffer without a write-back", () => {
    const changes: string[] = [];
    const value = "^XA\r\n^PW560\r\n^FO10,10^A0N,30,30^FDHi^FS\r\n^XZ";
    render(<ZplCodeMirror value={value} onChange={(v) => changes.push(v)} ariaLabel="zpl" placeholderText="ph" />);
    // A separator mismatch surfaced as a mount RangeError or an LF-joined onChange.
    expect(changes).toEqual([]);
  });

  it("mounts a lone-\\r buffer without writing normalized bytes to the store", () => {
    const changes: string[] = [];
    render(
      <ZplCodeMirror value={"^XA\n^FDa\rb^FS\n^XZ"} onChange={(v) => changes.push(v)} ariaLabel="zpl" placeholderText="ph" />,
    );
    expect(changes).toEqual([]);
  });

  it("mounts a mixed-separator buffer without a write-back and splits every line", () => {
    const changes: string[] = [];
    const value = "^XA\r\n^FDone^FS\r\n^XZ\n^XA\n^FDtwo^FS\n^XZ";
    const { container } = render(
      <ZplCodeMirror value={value} onChange={(v) => changes.push(v)} ariaLabel="zpl" placeholderText="ph" />,
    );
    expect(changes).toEqual([]);
    const lines = container.querySelectorAll(".cm-line");
    expect(lines.length).toBeGreaterThanOrEqual(6);
  });

  it("mounts an LF buffer cleanly", () => {
    const changes: string[] = [];
    render(
      <ZplCodeMirror value={"^XA\n^FDHi^FS\n^XZ"} onChange={(v) => changes.push(v)} ariaLabel="zpl" placeholderText="ph" />,
    );
    expect(changes).toEqual([]);
  });

  it("does not write back a prop-driven value change", () => {
    // Regression: with onChange as the session trigger, an echoed prop sync
    // would turn every canvas edit into a source-edit session (app freeze).
    const changes: string[] = [];
    const onChange = (v: string) => changes.push(v);
    const { rerender } = render(
      <ZplCodeMirror value={"^XA\n^FDone^FS\n^XZ"} onChange={onChange} ariaLabel="zpl" placeholderText="ph" />,
    );
    rerender(<ZplCodeMirror value={"^XA\n^FDtwo^FS\n^XZ"} onChange={onChange} ariaLabel="zpl" placeholderText="ph" />);
    expect(changes).toEqual([]);
  });
});

describe("ZplCodeMirror placeholder", () => {
  it("shows the placeholder only while the doc is empty, live on a locale switch", () => {
    const { container, rerender } = render(
      <ZplCodeMirror value="" onChange={vi.fn()} ariaLabel="zpl" placeholderText="Type ZPL" />,
    );
    expect(container.querySelector(".cm-placeholder")?.textContent).toBe("Type ZPL");
    // Locale switch mid-run must reconfigure, not keep the mount snapshot.
    rerender(
      <ZplCodeMirror value="" onChange={vi.fn()} ariaLabel="zpl" placeholderText="ZPL eingeben" />,
    );
    expect(container.querySelector(".cm-placeholder")?.textContent).toBe("ZPL eingeben");
    rerender(
      <ZplCodeMirror value="^XA^XZ" onChange={vi.fn()} ariaLabel="zpl" placeholderText="ZPL eingeben" />,
    );
    expect(container.querySelector(".cm-placeholder")).toBeNull();
  });
});

describe("ZplCodeMirror diagnostics", () => {
  it("maps string offsets to doc positions and renders the lint range", async () => {
    const { forEachDiagnostic } = await import("@codemirror/lint");
    // CRLF buffer: the one CRLF before the range shifts doc positions by one.
    const value = "^XA^FDx^FS\r\n^XZ^XZ";
    const strayAt = value.indexOf("^XZ^XZ") + 3;
    const { container } = render(
      <ZplCodeMirror
        value={value}
        onChange={vi.fn()}
        ariaLabel="zpl" placeholderText="ph"
        diagnostics={[{ from: strayAt, to: strayAt + 3, severity: "error", message: "boom" }]}
      />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement);
    expect(view).not.toBeNull();
    const seen: { from: number; to: number; message: string }[] = [];
    forEachDiagnostic(view!.state, (d, from, to) => seen.push({ from, to, message: d.message }));
    expect(seen).toEqual([{ from: strayAt - 1, to: strayAt + 2, message: "boom" }]);
    expect(container.querySelector(".cm-lintRange-error")).not.toBeNull();
  });

  it("clears the marker once a fresh build reports nothing", async () => {
    // The early-out must skip only the no-op case; skipping the transition
    // leaves a red squiggle on a buffer the user already repaired.
    const { forEachDiagnostic } = await import("@codemirror/lint");
    const value = "^XA^FDx^FSstray^XZ";
    const { container, rerender } = render(
      <ZplCodeMirror
        value={value}
        onChange={vi.fn()}
        ariaLabel="zpl" placeholderText="ph"
        diagnostics={[{ from: 10, to: 15, severity: "error", message: "boom" }]}
      />,
    );
    rerender(
      <ZplCodeMirror
        value={value}
        onChange={vi.fn()}
        ariaLabel="zpl" placeholderText="ph"
        diagnostics={[]}
      />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    const seen: string[] = [];
    forEachDiagnostic(view.state, (d) => seen.push(d.message));
    expect(seen).toEqual([]);
  });

  it("renders the repair site as a weaker second mark", async () => {
    const { forEachDiagnostic } = await import("@codemirror/lint");
    const value = "^XA^FDa^FS^XA^FDb^FS^XZ";
    const { container } = render(
      <ZplCodeMirror
        value={value}
        onChange={vi.fn()}
        ariaLabel="zpl" placeholderText="ph"
        diagnostics={[
          { from: 0, to: 3, severity: "error", message: "never closed" },
          { from: 10, to: 13, severity: "related", message: "still open here" },
        ]}
      />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    const seen: string[] = [];
    forEachDiagnostic(view.state, (d) => seen.push(d.severity));
    // One problem stays one problem: the context mark must not read as a
    // second error.
    expect(seen).toEqual(["error", "hint"]);
    expect(container.querySelector(".cm-lintRange-error")?.textContent).toBe("^XA");
  });

  it("renders a finding warning as CM warning, not error or hint", async () => {
    const { forEachDiagnostic } = await import("@codemirror/lint");
    const value = "^XA^FDa^FS^XZ~PH";
    const { container } = render(
      <ZplCodeMirror
        value={value}
        onChange={vi.fn()}
        ariaLabel="zpl" placeholderText="ph"
        diagnostics={[{ from: 13, to: 16, severity: "warning", message: "device action" }]}
      />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    const seen: string[] = [];
    forEachDiagnostic(view.state, (d) => seen.push(d.severity));
    expect(seen).toEqual(["warning"]);
    expect(container.querySelector(".cm-lintRange-warning")?.textContent).toBe("~PH");
  });

  it("applies a lint's repair at its live end, spelled with the prefix in force", async () => {
    const { forEachDiagnostic } = await import("@codemirror/lint");
    // ^CC remaps the prefix, so the inserted ^FS must read #FS here.
    const dropped = "#FO10,10#A0N,30,30#FDa";
    const value = `^XA^CC#\n${dropped}#FO10,60#A0N,30,30#FDb#FS#XZ`;
    const from = value.indexOf(dropped);
    const onChange = vi.fn();
    const { container } = render(
      <ZplCodeMirror
        value={value}
        onChange={onChange}
        ariaLabel="zpl" placeholderText="ph"
        diagnostics={[{ from, to: from + dropped.length, severity: "warning", message: "dropped", fix: { command: "^FS", label: "Insert ^FS", place: "after" } }]}
      />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    const seen: { d: Diagnostic; to: number }[] = [];
    forEachDiagnostic(view.state, (d, _from, to) => seen.push({ d, to }));
    expect(seen[0]?.d.actions?.map((a) => a.name)).toEqual(["Insert ^FS"]);
    act(() => seen[0]?.d.actions?.[0]?.apply(view, from, seen[0].to));
    expect(view.state.doc.toString()).toContain(`${dropped}#FS#FO10,60`);
    expect(onChange).toHaveBeenCalledWith(expect.stringContaining(`${dropped}#FS#FO10,60`));
  });

  it("closes an open format before the opener that interrupts it, spelled with the prefix in force", async () => {
    const { forEachDiagnostic } = await import("@codemirror/lint");
    const value = "^CC#\n#XA#FO10,10#FDa#FS\n#XA#FDb#FS#XZ";
    const from = value.indexOf("#XA");
    const { container } = render(
      <ZplCodeMirror
        value={value}
        onChange={vi.fn()}
        ariaLabel="zpl" placeholderText="ph"
        diagnostics={[{ from, to: from + 3, severity: "error", message: "open", fix: { command: "^XZ", label: "Insert ^XZ", place: "closeFormat" } }]}
      />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    const seen: { d: Diagnostic; from: number; to: number }[] = [];
    forEachDiagnostic(view.state, (d, start, end) => seen.push({ d, from: start, to: end }));
    act(() => seen[0]?.d.actions?.[0]?.apply(view, seen[0].from, seen[0].to));
    expect(view.state.doc.toString()).toBe("^CC#\n#XA#FO10,10#FDa#FS\n#XZ\n#XA#FDb#FS#XZ");
  });

  it("keeps the field's trailing data when the lint's end was trimmed", async () => {
    const { forEachDiagnostic } = await import("@codemirror/lint");
    // The parser trims the span for the underline, but "ab   " is the data.
    const value = "^XA^FO10,10^A0N,30,30^FDab   \n^FO10,60^A0N,30,30^FDb^FS^XZ";
    const to = value.indexOf("^FDab") + 5;
    const { container } = render(
      <ZplCodeMirror
        value={value}
        onChange={vi.fn()}
        ariaLabel="zpl" placeholderText="ph"
        diagnostics={[{ from: 3, to, severity: "warning", message: "dropped", fix: { command: "^FS", label: "Insert ^FS", place: "after" } }]}
      />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    const seen: { d: Diagnostic; to: number }[] = [];
    forEachDiagnostic(view.state, (d, _from, end) => seen.push({ d, to: end }));
    act(() => seen[0]?.d.actions?.[0]?.apply(view, 3, seen[0].to));
    expect(view.state.doc.toString()).toContain("^FDab   \n^FS^FO10,60");
  });

  it("leaves a read-only pane alone when its repair is applied", async () => {
    const { forEachDiagnostic } = await import("@codemirror/lint");
    const value = "^XA^FO1,1^FDa^FO2,2^FDb^FS^XZ";
    const onChange = vi.fn();
    const { container } = render(
      <ZplCodeMirror
        value={value}
        onChange={onChange}
        ariaLabel="zpl" placeholderText="ph" readOnly
        diagnostics={[{ from: 3, to: 12, severity: "warning", message: "dropped", fix: { command: "^FS", label: "Insert ^FS", place: "after" } }]}
      />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    const seen: { d: Diagnostic; to: number }[] = [];
    forEachDiagnostic(view.state, (d, _from, to) => seen.push({ d, to }));
    act(() => seen[0]?.d.actions?.[0]?.apply(view, 3, seen[0].to));
    expect(view.state.doc.toString()).toBe(value);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not re-dispatch an identical set (an open tooltip would close)", () => {
    const value = "^XA^FDx^FSstray^XZ";
    const lint = () => [{ from: 10, to: 15, severity: "error" as const, message: "boom" }];
    const { container, rerender } = render(
      <ZplCodeMirror value={value} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" diagnostics={lint()} />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    const dispatches = vi.spyOn(view, "dispatch" as never);
    // A settled re-parse hands a fresh but equal array every 300ms.
    rerender(
      <ZplCodeMirror value={value} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" diagnostics={lint()} />,
    );
    expect(dispatches).not.toHaveBeenCalled();
  });

  it("does not re-dispatch after the lag, when the settled parse marks the same bytes", () => {
    // null -> CM maps the mark through the edit -> the fresh build describes
    // the same bytes at shifted offsets. The editor already shows them.
    const value = "^XA^FDx^FSstray^XZ";
    const { container, rerender } = render(
      <ZplCodeMirror
        value={value}
        onChange={vi.fn()}
        ariaLabel="zpl" placeholderText="ph"
        diagnostics={[{ from: 10, to: 15, severity: "error" as const, message: "boom" }]}
      />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    const shifted = "AB" + value;
    rerender(
      <ZplCodeMirror value={shifted} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" diagnostics={null} />,
    );
    const dispatches = vi.spyOn(view, "dispatch" as never);
    rerender(
      <ZplCodeMirror
        value={shifted}
        onChange={vi.fn()}
        ariaLabel="zpl" placeholderText="ph"
        diagnostics={[{ from: 12, to: 17, severity: "error" as const, message: "boom" }]}
      />,
    );
    expect(dispatches).not.toHaveBeenCalled();
  });

  it("keeps the previous set live-mapped while the parse lags (null)", async () => {
    // Re-dispatching a lagging build would re-anchor its offsets onto the
    // newer doc and dim live commands.
    const { forEachDiagnostic } = await import("@codemirror/lint");
    const value = "^XA^FDx^FSstray^XZ";
    const lints = [{ from: 10, to: 15, severity: "error" as const, message: "ignored" }];
    const { container, rerender } = render(
      <ZplCodeMirror value={value} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" diagnostics={lints} />,
    );
    rerender(
      <ZplCodeMirror value={"AB" + value} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" diagnostics={null} />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    const seen: string[] = [];
    forEachDiagnostic(view.state, (_d, from, to) => seen.push(view.state.doc.sliceString(from, to)));
    expect(seen).toEqual(["stray"]);
  });
});

describe("ZplCodeMirror history epoch", () => {
  it("clears the undo history when the epoch bumps", async () => {
    const changes: string[] = [];
    const props = (epoch: number) => ({
      value: "^XA\n^FDone^FS\n^XZ",
      onChange: (v: string) => changes.push(v),
      ariaLabel: "zpl",
      placeholderText: "ph",
      historyEpoch: epoch,
    });
    const { container, rerender } = render(<ZplCodeMirror {...props(0)} />);
    const view = EditorView.findFromDOM(container as HTMLElement);
    expect(view).not.toBeNull();
    act(() => {
      view!.dispatch({ changes: { from: 8, insert: "X" } });
    });
    expect(changes).toHaveLength(1);
    // Store echo, then an APPLY ends the session: the new export CONTAINS the
    // edit (unlike cancel, whose revert-splice annuls the event spatially),
    // so the history event stays mappable and only the epoch clear kills it.
    rerender(<ZplCodeMirror {...props(0)} value={changes[0]!} />);
    rerender(<ZplCodeMirror {...props(1)} value={changes[0]!} />);
    const { undo } = await import("@codemirror/commands");
    act(() => {
      undo(view!);
    });
    expect(changes).toHaveLength(1);
    expect(view!.state.doc.toString()).toBe(changes[0]);
  });
});

describe("ZplCodeMirror payload folding", () => {
  it("auto-folds a payload blob pasted after mount", async () => {
    const { container } = render(
      <ZplCodeMirror value={"^XA\n^XZ"} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement);
    expect(view).not.toBeNull();
    const blob = `^GFA,8,8,1,${"F".repeat(3000)}^FS\n`;
    act(() => {
      view?.dispatch({ changes: { from: 4, insert: blob } });
    });
    await waitFor(() => {
      expect(container.querySelector(".cm-foldPlaceholder")).not.toBeNull();
    });
  });

  it("keeps folds through a small prop change (minimal splice, not full replace)", async () => {
    const doc = (fd: string) => `^XA\n^GFA,8,8,1,${"F".repeat(3000)}^FS\n^FD${fd}^FS\n^XZ`;
    const onChange = vi.fn();
    const { container, rerender } = render(
      <ZplCodeMirror value={doc("one")} onChange={onChange} ariaLabel="zpl" placeholderText="ph" />,
    );
    await waitFor(() => {
      expect(container.querySelector(".cm-foldPlaceholder")).not.toBeNull();
    });
    rerender(<ZplCodeMirror value={doc("two")} onChange={onChange} ariaLabel="zpl" placeholderText="ph" />);
    // Synchronously, no waitFor: a full replace dropped the fold and only a
    // deferred rescan restored it (visible flicker per drag/resize frame).
    expect(container.querySelector(".cm-foldPlaceholder")).not.toBeNull();
  });

  it("skips highlight dispatches when the set content is unchanged", () => {
    const lines = () => new Set([1]);
    const onChange = vi.fn();
    const { container, rerender } = render(
      <ZplCodeMirror value={"^XA\n^FDx^FS\n^XZ"} onChange={onChange} ariaLabel="zpl" placeholderText="ph" highlightLines={lines()} />,
    );
    const view = EditorView.findFromDOM(container as HTMLElement);
    expect(view).not.toBeNull();
    const dispatches = vi.spyOn(view!, "dispatch" as never);
    // Fresh Set identity, same content: reacting to identity re-scrolled the
    // pane on every model change while an object was selected.
    rerender(
      <ZplCodeMirror value={"^XA\n^FDx^FS\n^XZ"} onChange={onChange} ariaLabel="zpl" placeholderText="ph" highlightLines={lines()} />,
    );
    expect(dispatches).not.toHaveBeenCalled();
  });

  it("marks the lines of the page's block and scrolls only on a page switch", () => {
    const doc = "^XA\n^FDone^FS\n^XZ\n^XA\n^FDtwo^FS\n^XZ";
    const editor = (page: number, lines: { first: number; last: number } | null, selected: number[] = []) => (
      <ZplCodeMirror value={doc} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" insertPage={page} pageLines={lines} highlightLines={new Set(selected)} />
    );
    const { container, rerender } = render(editor(0, { first: 0, last: 2 }));
    const marked = () => [...container.querySelectorAll(".cm-lineNumbers .cm-zplPageGutter")].map((number) => number.textContent);
    expect(marked()).toEqual(["1", "2", "3"]);
    const view = EditorView.findFromDOM(container as HTMLElement)!;
    const dispatches = vi.spyOn(view, "dispatch");
    // A page switch sends the mark and the scroll together and any other change sends the mark alone.
    const effects = () => dispatches.mock.calls.map((call) => ((call[0] as { effects?: unknown[] }).effects ?? []).length);
    // A fresh object with the same lines stands for a model change while the page stays.
    rerender(editor(0, { first: 0, last: 2 }));
    expect(dispatches).not.toHaveBeenCalled();
    // An edit above or inside the block moves the range without a page switch.
    rerender(editor(0, { first: 0, last: 1 }));
    expect(marked()).toEqual(["1", "2"]);
    expect(effects()).toEqual([1]);
    rerender(editor(1, { first: 3, last: 5 }));
    expect(marked()).toEqual(["4", "5", "6"]);
    expect(effects()).toEqual([1, 2]);
    // The scroll target runs from the block's end to its start.
    const target = (dispatches.mock.calls[1]![0] as unknown as { effects: { value: { range: { anchor: number; head: number } } }[] }).effects[1]!.value.range;
    expect([target.head, target.anchor]).toEqual([doc.indexOf("^XA", 1), doc.length]);
    rerender(editor(1, null));
    expect(marked()).toEqual([]);
    // A switch while nothing is marked scrolls once the block is shown again.
    dispatches.mockClear();
    rerender(editor(0, null));
    rerender(editor(0, { first: 0, last: 2 }));
    expect(effects()).toEqual([2]);
    // A selection that arrives with the switch keeps its own scroll.
    dispatches.mockClear();
    rerender(editor(1, { first: 3, last: 5 }, [4]));
    expect(effects()).toEqual([2, 1]);
  });

  it("re-folds a blob after a prop-driven document replace", async () => {
    // The full-doc sync drops fold ranges; the typed-in-a-blob protection
    // must not stop the re-fold (the replaced range contains overlong lines).
    const blob = (fd: string) => `^XA\n^GFA,8,8,1,${"F".repeat(3000)}^FS\n^FD${fd}^FS\n^XZ`;
    const onChange = vi.fn();
    const { container, rerender } = render(
      <ZplCodeMirror value={blob("one")} onChange={onChange} ariaLabel="zpl" placeholderText="ph" />,
    );
    await waitFor(() => {
      expect(container.querySelector(".cm-foldPlaceholder")).not.toBeNull();
    });
    rerender(<ZplCodeMirror value={blob("two")} onChange={onChange} ariaLabel="zpl" placeholderText="ph" />);
    await waitFor(() => {
      expect(container.querySelector(".cm-foldPlaceholder")).not.toBeNull();
    });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps a blob folded when a sync moves it and the line above it", () => {
    const doc = (x: number) => `^XA\n^FO${x},10^FDa^FS\n^FO${x + 10},20^GFA,8,8,1,${"F".repeat(3000)}^FS\n^XZ`;
    const { container, rerender } = render(<ZplCodeMirror value={doc(10)} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" />);
    expect(container.querySelector(".cm-foldPlaceholder")).not.toBeNull();
    rerender(<ZplCodeMirror value={doc(11)} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" />);
    expect(container.querySelector(".cm-foldPlaceholder")).not.toBeNull();
  });

  it("keeps two equal blobs when a sync adds a line ahead and changes one behind", async () => {
    const blob = `^GFA,8,8,1,${"F".repeat(3000)}^FS\n`;
    const doc = (ahead: string, fd: string) => `^XA\n${ahead}${blob}${blob}^FD${fd}^FS\n^XZ`;
    const { container, rerender } = render(<ZplCodeMirror value={doc("", "one")} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" />);
    const view = EditorView.findFromDOM(container as HTMLElement);
    if (!view) throw new Error("no editor");
    const foldedLines = () => {
      const lines: number[] = [];
      foldedRanges(view.state).between(0, view.state.doc.length, (from) => void lines.push(view.state.doc.lineAt(from).number));
      return lines;
    };
    await waitFor(() => expect(foldedLines()).toEqual([2, 3]));
    const second = view.state.doc.line(3);
    let open: { from: number; to: number } | null = null;
    foldedRanges(view.state).between(second.from, second.to, (from, to) => void (open = { from, to }));
    if (!open) throw new Error("no fold to open");
    const range = open;
    act(() => view.dispatch({ effects: unfoldEffect.of(range) }));
    rerender(<ZplCodeMirror value={doc("^PW1\n", "two")} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(foldedLines()).toEqual([3]);
  });

  it("keeps a blob folded when a sync changes the lines around it", async () => {
    const doc = (mode: string) => `^XA\n${mode}^GFA,8,8,1,${"F".repeat(3000)}^FS\n^XZ\n^XA\n${mode}^FDx^FS\n^XZ`;
    const { container, rerender } = render(<ZplCodeMirror value={doc("")} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" />);
    await waitFor(() => {
      expect(container.querySelector(".cm-foldPlaceholder")).not.toBeNull();
    });
    rerender(<ZplCodeMirror value={doc("^MMD\n")} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector(".cm-foldPlaceholder")).not.toBeNull();
  });

  it("auto-folds when a small paste pushes an existing blob line over the cap", async () => {
    const nearCap = `^GFA,8,8,1,${"F".repeat(1980)}`;
    const { container } = render(
      <ZplCodeMirror value={`^XA\n${nearCap}\n^XZ`} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" />,
    );
    expect(container.querySelector(".cm-foldPlaceholder")).toBeNull();
    const view = EditorView.findFromDOM(container as HTMLElement);
    act(() => {
      view?.dispatch({ changes: { from: 4 + nearCap.length, insert: "F".repeat(100) } });
    });
    await waitFor(() => {
      expect(container.querySelector(".cm-foldPlaceholder")).not.toBeNull();
    });
  });
});

describe("ZplCodeMirror sidecar lines", () => {
  // One envelope of each generation: the pane must hide what any release wrote.
  const sidecar = '^FXZPLab:{"dpmm":8,"w":70,"h":40}^FS';
  const qr = '^FXZPLLAB:{"qr":{"content":"A","mag":4}}^FS^FO10,10^GFA,1,1,1,00^FS';
  const value = ["^XA", sidecar, "^PW560", qr, "^FO10,10^A0N,30,30^FDHi^FS", "^XZ"].join("\n");
  const mount = (doc = value, hide = true, onChange: (v: string) => void = vi.fn()) => {
    const { container, rerender } = render(
      <ZplCodeMirror value={doc} onChange={onChange} ariaLabel="zpl" placeholderText="ph" hideSidecars={hide} />,
    );
    return { container, rerender, view: EditorView.findFromDOM(container as HTMLElement)! };
  };
  const gutter = (container: HTMLElement) =>
    [...container.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].map((e) => e.textContent).slice(1);

  it("shows, copies and numbers the export bytes while the buffer keeps every sidecar", () => {
    const changes: string[] = [];
    const { container, view } = mount(value, true, (v) => changes.push(v));
    expect(view.state.doc.toString()).toBe(value);
    expect(container.textContent).not.toMatch(/ZPL(ab|LAB):/);
    expect(container.querySelectorAll(".cm-line").length).toBe(5);
    const copy = view.state.facet(EditorView.clipboardOutputFilter);
    expect(copy.reduce((t, f) => f(t, view.state), value)).toBe(stripSidecarComments(value));
    expect(gutter(container)).toEqual(["1", "2", "3", "4", "5"]);
    expect(changes).toEqual([]);
  });

  it("keeps hidden bytes out of reach of the caret and of caret deletions", () => {
    const changes: string[] = [];
    const { view } = mount(value, true, (v) => changes.push(v));
    const hiddenStart = value.indexOf(sidecar);
    view.dispatch({ selection: { anchor: hiddenStart - 1 } });
    cursorCharRight(view);
    expect(view.state.selection.main.head).toBe(value.indexOf("^PW560"));
    view.dispatch({ selection: { anchor: value.indexOf("^PW560") } });
    deleteCharBackward(view);
    view.dispatch({ selection: { anchor: hiddenStart - 1 } });
    deleteCharForward(view);
    expect(view.state.doc.toString()).toBe(value);
    expect(changes).toEqual([]);
    view.dispatch({ selection: { anchor: 0, head: value.indexOf("^PW560") } });
    deleteCharBackward(view);
    expect(view.state.doc.toString().startsWith("^PW560")).toBe(true);
  });

  it("keeps every sidecar hidden through edits anywhere in the buffer", () => {
    const inside = (at: number) => sidecarRanges(value).some((r) => r.start < at && at < r.end);
    for (let at = 0; at <= value.length; at++) {
      if (inside(at)) continue;
      const { container, view } = mount();
      view.dispatch({ changes: { from: at, insert: "x" }, userEvent: "input.type" });
      expect(container.textContent, `insert at ${at}`).not.toMatch(/ZPL(ab|LAB):/);
      cleanup();
    }
    const { container, view } = mount();
    view.dispatch({ changes: { from: view.state.doc.line(1).to, insert: `\n${sidecar}` }, userEvent: "input.paste" });
    expect(container.querySelectorAll(".cm-line").length).toBe(5);
    expect([...container.querySelectorAll(".cm-line")].map((l) => l.textContent)).not.toContain("");
  });

  it("counts a break an inline sidecar swallows", () => {
    const { container } = mount(["^XA", `^FO1,1^FDx^FS${sidecar}`, "^PW560", "^XZ"].join("\n"));
    expect(gutter(container)).toEqual(["1", "2", "3"]);
  });

  it("shows them when metadata is kept and after the setting flips back", () => {
    const { container, rerender } = mount();
    expect(container.textContent).not.toMatch(/ZPL(ab|LAB):/);
    rerender(<ZplCodeMirror value={value} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" hideSidecars={false} />);
    expect(container.textContent).toMatch(/ZPL(ab|LAB):/);
    expect(container.querySelectorAll(".cm-line").length).toBe(6);
  });

  it.each([
    ["a hidden sidecar line", ["^XA", sidecar, "^PW560", "^XZ"].join("\n"), 2, 1],
    ["a hidden sidecar on the first line", [sidecar, "^XA", "^PW560", "^XZ"].join("\n"), 1, 0],
    ["two hidden sidecar lines", ["^XA", sidecar, sidecar, "^PW560", "^XZ"].join("\n"), 3, 1],
    ["a hidden CRLF sidecar line", ["^XA", sidecar, "^PW560", "^XZ"].join("\r\n"), 2, 1],
  ])("keeps the line marks of the line after %s", (_name, doc, line, shown) => {
    const { container } = render(
      <ZplCodeMirror value={doc} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" hideSidecars pageLines={{ first: line, last: line }} highlightLines={new Set([line])} />,
    );
    const after = [...container.querySelectorAll(".cm-line")][shown];
    expect(after?.classList.contains("cm-zplSelectedLine")).toBe(true);
    const number = [...container.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].slice(1)[shown];
    expect(number?.classList.contains("cm-zplPageGutter")).toBe(true);
  });

  it.each([["without", ""], ["with", "\n"]])("shows no empty line for a sidecar on the last line %s a break", (_name, tail) => {
    const { container } = mount(["^XA", "^XZ", sidecar].join("\n") + tail);
    expect(container.querySelectorAll(".cm-line").length).toBe(2);
    expect(gutter(container)).toEqual(["1", "2"]);
  });

  it("keeps the empty line after a hidden sidecar line", () => {
    const { container } = mount(["^XA", sidecar, "", "^XZ"].join("\n"));
    expect([...container.querySelectorAll(".cm-line")].map((line) => line.textContent)).toEqual(["^XA", "", "^XZ"]);
    expect(gutter(container)).toEqual(["1", "2", "3"]);
  });

  it("hides a CRLF sidecar line and its break", () => {
    const { container } = mount(value.replace(/\n/g, "\r\n"));
    expect(container.querySelectorAll(".cm-line").length).toBe(5);
    expect(gutter(container)).toEqual(["1", "2", "3", "4", "5"]);
  });
});

describe("ZplCodeMirror caret page", () => {
  const doc = "^XA\n^FDone^FS\n^XZ\n^XA\n^FDtwo^FS\n^XZ";
  const second = doc.indexOf("^XA", 1);
  const spans = [{ start: 0, end: second - 1 }, { start: second, end: doc.length }];
  type Props = Partial<Parameters<typeof ZplCodeMirror>[0]>;
  const mount = (props: Props = {}) => {
    const onCursorPage = vi.fn();
    const changes: string[] = [];
    const ref = createRef<ZplCodeMirrorHandle>();
    const editor = (next: Props) => (
      <ZplCodeMirror ref={ref} value={doc} onChange={(v) => changes.push(v)} ariaLabel="zpl" placeholderText="ph" pageSpans={spans} onCursorPage={onCursorPage} {...next} />
    );
    const r = render(editor(props));
    const view = EditorView.findFromDOM(r.container as HTMLElement)!;
    const click = (needle: string, text = doc) => act(() => view.dispatch({ selection: { anchor: text.indexOf(needle) }, userEvent: "select.pointer" }));
    return { view, ref, changes, onCursorPage, click, rerender: (next: Props) => r.rerender(editor(next)) };
  };

  it("reports the page of a caret that left the drawn page", () => {
    const { onCursorPage, click } = mount();
    click("^FDone");
    expect(onCursorPage).not.toHaveBeenCalled();
    click("^FDtwo");
    expect(onCursorPage.mock.calls).toEqual([[1]]);
  });

  it("marks the first line of each page after the first with a seam", () => {
    const { view } = mount();
    const seams = () => [...view.dom.querySelectorAll(".cm-zplPageSeam")].map((e) => view.state.doc.lineAt(view.posAtDOM(e)).number);
    expect(seams()).toEqual([4]);
    act(() => view.dispatch({ changes: { from: 0, insert: "^FX\n" } }));
    expect(seams()).toEqual([5]);
  });

  it("reports nothing for a range", () => {
    const { view, onCursorPage } = mount();
    act(() => view.dispatch({ selection: { anchor: 0, head: doc.length }, userEvent: "select.pointer" }));
    expect(onCursorPage).not.toHaveBeenCalled();
  });

  it("reports the caret's page once the session exists", () => {
    const { onCursorPage, click, rerender } = mount({ onCursorPage: undefined });
    click("^FDtwo");
    rerender({});
    expect(onCursorPage.mock.calls).toEqual([[1]]);
  });

  it("reports text typed on another page at once", () => {
    const { view, onCursorPage, rerender } = mount();
    const typed = doc.replace("^FDtwo", "^FDtwox");
    act(() => view.dispatch({ changes: { from: doc.indexOf("two") + 3, insert: "x" }, selection: { anchor: doc.indexOf("two") + 4 }, userEvent: "input.type" }));
    expect(onCursorPage.mock.calls).toEqual([[1]]);
    rerender({ value: typed, pageSpans: null, insertPage: 1 });
    expect(onCursorPage).toHaveBeenCalledTimes(1);
  });

  it("reports the page a fresh parse puts the placed caret on", () => {
    const { onCursorPage, click, rerender } = mount();
    click("^FDone");
    rerender({ pageSpans: [{ start: 0, end: 3 }, { start: 3, end: doc.length }] });
    expect(onCursorPage.mock.calls).toEqual([[1]]);
  });

  it("takes the same spans again once an undo restores their text", () => {
    const { view, onCursorPage, click, rerender } = mount();
    act(() => view.dispatch({ changes: { from: 0, to: doc.length, insert: "^" }, userEvent: "input.type" }));
    rerender({ value: "^", pageSpans: null });
    act(() => view.dispatch({ changes: { from: 0, to: 1, insert: doc }, userEvent: "undo" }));
    rerender({});
    click("^FDtwo");
    expect(onCursorPage.mock.calls).toEqual([[1]]);
  });

  it("keeps the caret that drove the page switch", () => {
    const { ref, changes, click, rerender } = mount();
    click("^FDtwo");
    rerender({ insertPage: 1 });
    act(() => ref.current!.insertCommand("^LL"));
    expect(changes.at(-1)).toBe(doc.replace("^FDtwo", "^LL^FDtwo"));
  });

  it("forgets a caret on a page other than the switched one", () => {
    const { ref, changes, onCursorPage, click, rerender } = mount({ insertPage: 1 });
    click("^FDtwo");
    rerender({ insertPage: 0 });
    act(() => ref.current!.insertCommand("^LL"));
    expect(changes.at(-1)).toBe(doc.replace("^FDone^FS\n", "^FDone^FS\n^LL\n"));
    expect(onCursorPage).not.toHaveBeenCalled();
  });

  it("forgets a range across two pages on a page switch", () => {
    const { view, ref, changes, rerender } = mount();
    act(() => view.dispatch({ selection: { anchor: doc.indexOf("one"), head: doc.indexOf("two") }, userEvent: "select.pointer" }));
    rerender({ insertPage: 1 });
    act(() => ref.current!.insertCommand("^LL"));
    expect(changes.at(-1)).toBe(doc.replace("^FDtwo^FS\n", "^FDtwo^FS\n^LL\n"));
  });

  it("keeps the caret when a parse drops a page ahead of it", () => {
    const three = `${doc}\n^XA\n^FDthree^FS\n^XZ`;
    const third = three.lastIndexOf("^XA");
    const { ref, changes, click, rerender } = mount({ value: three, insertPage: 2, pageSpans: [{ start: 0, end: second }, { start: second, end: third }, { start: third, end: three.length }] });
    click("^FDthree", three);
    rerender({ value: three, insertPage: 1, pageSpans: [{ start: 0, end: third }, { start: third, end: three.length }] });
    act(() => ref.current!.insertCommand("^LL"));
    expect(changes.at(-1)).toBe(three.replace("^FDthree", "^LL^FDthree"));
  });

  it("reports the caret's page when an edit across two blocks drops the drawn page", () => {
    const three = `${doc}\n^XA\n^FDthree^FS\n^XZ`;
    const third = three.lastIndexOf("^XA");
    const { view, onCursorPage, click, rerender } = mount({ value: three, insertPage: 2, pageSpans: [{ start: 0, end: second }, { start: second, end: third }, { start: third, end: three.length }] });
    click("^FDthree", three);
    const seam = three.indexOf("^XZ\n^XA");
    const merged = three.slice(0, seam) + three.slice(seam + 8);
    act(() => view.dispatch({ changes: { from: seam, to: seam + 8 }, selection: { anchor: seam }, userEvent: "delete.selection" }));
    const last = merged.lastIndexOf("^XA");
    rerender({ value: merged, insertPage: 1, pageSpans: [{ start: 0, end: last }, { start: last, end: merged.length }] });
    expect(onCursorPage.mock.calls).toEqual([[0]]);
  });

  it("converts the spans of a CRLF text to editor positions", () => {
    const crlf = doc.replace(/\n/g, "\r\n");
    const start = crlf.indexOf("^XA", 1);
    const { onCursorPage, click } = mount({ value: crlf, pageSpans: [{ start: 0, end: start }, { start, end: crlf.length }] });
    click("^XA\n^FDtwo", doc);
    expect(onCursorPage.mock.calls).toEqual([[1]]);
  });

  it("converts the spans of a text with mixed line endings", () => {
    const mixed = doc.replace("\n", "\r\n");
    const start = mixed.indexOf("^XA", 1);
    const { onCursorPage, click } = mount({ value: mixed, pageSpans: [{ start: 0, end: start }, { start, end: mixed.length }] });
    click("^FDone", doc);
    click("^XA\n^FDtwo", doc);
    expect(onCursorPage.mock.calls).toEqual([[1]]);
  });
});

describe("a sync that rewrites blobs in mixed fold state", () => {
  const oneLine = (fill: string) => `^GFA,8,8,1,${fill.repeat(3000)}^FS\n`;
  const sameFirstLine = (fill: string) => `~DYE:X.GRF,B,G,1,,${"0".repeat(60)}\n${fill.repeat(3000)}\n`;
  const doc = (blobs: string, fd: string) => `^XA\n^FD${fd}^FS\n${blobs}^FD${fd}^FS\n^XZ`;

  /** Mounts `blobs`, unfolds the blob filled with `open` and syncs to `next`. */
  const foldedAfter = async (blobs: string[], open: string, next: string[], blob = oneLine): Promise<string[]> => {
    const editor = (value: string) => <ZplCodeMirror value={value} onChange={vi.fn()} ariaLabel="zpl" placeholderText="ph" />;
    const { container, rerender } = render(editor(doc(blobs.map(blob).join(""), "one")));
    const view = EditorView.findFromDOM(container as HTMLElement);
    if (!view) throw new Error("no editor");
    const folds = () => {
      const ranges: { from: number; to: number; fill: string }[] = [];
      foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => void ranges.push({ from, to, fill: view.state.doc.sliceString(to - 4, to - 3) }));
      return ranges;
    };
    await waitFor(() => expect(folds()).toHaveLength(blobs.length));
    const target = folds().find((fold) => fold.fill === open);
    if (!target) throw new Error("no fold to open");
    act(() => view.dispatch({ effects: unfoldEffect.of(target) }));
    rerender(editor(doc(next.map(blob).join(""), "two")));
    await new Promise((resolve) => setTimeout(resolve, 20));
    return folds().map((fold) => fold.fill);
  };

  it("keeps the folded blob folded and leaves the open one open", async () => {
    expect(await foldedAfter(["F", "E"], "E", ["F", "E"])).toEqual(["F"]);
  });

  it("auto-folds a blob the sync adds ahead of an open one", async () => {
    expect(await foldedAfter(["E"], "E", ["F", "E"])).toEqual(["F"]);
  });

  it("keeps the open blob open when the sync drops a folded blob ahead of it", async () => {
    expect(await foldedAfter(["F", "E"], "E", ["E"])).toEqual([]);
  });

  it("keeps the open blob open when the dropped folded blob starts with the same line", async () => {
    expect(await foldedAfter(["F", "E"], "E", ["E"], sameFirstLine)).toEqual([]);
  });

  it("keeps the folded blob folded when the sync drops an open blob ahead of it", async () => {
    expect(await foldedAfter(["E", "F"], "E", ["F"])).toEqual(["F"]);
  });
});
