// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { ZPLOutput } from "./ZPLOutput";
import { SourceShadowSync } from "../SourceShadowSync";
import { selectRenderPageIndex, selectViewedPageIndex, useLabelStore } from "../../store/labelStore";
import type { LabelObject, Page } from "@zplab/core/types/Group";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const textObject = (id: string, content: string): LabelObject =>
  ({ id, type: "text", x: 10, y: 10, rotation: 0, props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as never;

beforeEach(() => {
  vi.useFakeTimers();
  useLabelStore.setState({
    label: { widthMm: 70, heightMm: 40, dpmm: 8 },
    pages: [{ objects: [textObject("a", "one")] }, { objects: [textObject("b", "two")] }] as Page[],
    variables: [],
    currentPageIndex: 0,
    selectedIds: [],
    previewMode: { status: "idle" },
    sourceEdit: { status: "off" },
    sourceShadow: null,
  });
});

function mount() {
  const r = render(
    <>
      <SourceShadowSync />
      <ZPLOutput onResizeMouseDown={() => undefined} />
    </>,
  );
  const view = EditorView.findFromDOM(r.container.querySelector<HTMLElement>(".cm-editor")!)!;
  const text = () => view.state.doc.toString();
  const click = (needle: string) => act(() => view.dispatch({ selection: { anchor: text().indexOf(needle) }, userEvent: "select.pointer" }));
  const type = (insert: string) =>
    act(() => {
      const at = view.state.selection.main.head;
      view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, userEvent: "input.type" });
    });
  const retype = (next: string) =>
    act(() => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next[0] }, selection: { anchor: 1 }, userEvent: "input.type" });
      view.dispatch({ changes: { from: 1, insert: next.slice(1) }, selection: { anchor: next.length }, userEvent: "input.type" });
    });
  const cut = (from: string, to: string) =>
    act(() => {
      const start = text().indexOf(from);
      view.dispatch({ changes: { from: start, to: text().indexOf(to, start) + to.length }, selection: { anchor: start }, userEvent: "delete.selection" });
    });
  const parse = () => act(() => vi.advanceTimersByTime(400));
  return { click, type, retype, cut, parse };
}

const page = () => selectRenderPageIndex(useLabelStore.getState());

describe("the canvas page under the text caret", () => {
  it("stays while the text is only read and follows the keystroke that starts the session", () => {
    const { click, type } = mount();
    click("two");
    expect(page()).toBe(0);
    type("x");
    expect(useLabelStore.getState().sourceEdit.status).toBe("editing");
    expect(page()).toBe(1);
  });

  it("follows a click into another block during the session", () => {
    const { click, type, parse } = mount();
    click("one");
    type("x");
    parse();
    click("two");
    expect(page()).toBe(1);
    click("one");
    expect(page()).toBe(0);
  });

  it("follows the caret again after the pager chose another page", () => {
    const { click, type } = mount();
    click("two");
    type("x");
    act(() => useLabelStore.getState().setCurrentPage(0));
    expect(page()).toBe(0);
    type("y");
    expect(page()).toBe(1);
  });

  it("shows a page typed into the text once the parse knows it", () => {
    const { click, type, parse } = mount();
    click("two");
    type("x");
    parse();
    act(() => useLabelStore.getState().setCurrentPage(0));
    click("^XZ");
    type("^FO5,5^FDnew^FS^XZ\n^XA");
    expect(page()).toBe(0);
    parse();
    expect(useLabelStore.getState().sourceShadow?.doc?.pages).toHaveLength(3);
    expect(page()).toBe(1);
  });

  it("stays on its page while the whole text is retyped", () => {
    act(() => useLabelStore.getState().setCurrentPage(1));
    const { retype, parse } = mount();
    retype("^XA^FO10,10^A0N,30,30^FDp1^FS^XZ\n^XA^FO10,10^A0N,30,30^FDp2^FS^XZ");
    expect(page()).toBe(1);
    parse();
    expect(page()).toBe(1);
  });

  it("reads the drawn page when the draft has fewer pages than the document", () => {
    act(() => useLabelStore.setState({ pages: [{ objects: [] }, { objects: [] }, { objects: [] }] as Page[], currentPageIndex: 2 }));
    const { click, retype, parse } = mount();
    retype("^XA^FO10,10^A0N,30,30^FDp1^FS^XZ\n^XA^FO10,10^A0N,30,30^FDp2^FS^XZ");
    parse();
    // The canvas already draws the last page of the draft, so a click into its block switches nothing.
    click("p2");
    expect(selectViewedPageIndex(useLabelStore.getState())).toBe(2);
  });

  it("follows the caret when an edit across two blocks drops the drawn page", () => {
    act(() => useLabelStore.setState({ pages: [{ objects: [textObject("a", "one")] }, { objects: [textObject("b", "two")] }, { objects: [textObject("c", "three")] }] as Page[], currentPageIndex: 2 }));
    const { click, type, cut, parse } = mount();
    click("three");
    type("x");
    parse();
    cut("^XZ", "^XA");
    parse();
    expect(useLabelStore.getState().sourceShadow?.doc?.pages).toHaveLength(2);
    expect(page()).toBe(0);
  });

  it("follows the pages still drawn while the draft is refused", () => {
    const { click, type, parse } = mount();
    click("one");
    type("x");
    parse();
    click("one");
    type("^XA");
    parse();
    expect(useLabelStore.getState().sourceShadow?.refusal).not.toBeNull();
    click("two");
    expect(page()).toBe(1);
  });
});
