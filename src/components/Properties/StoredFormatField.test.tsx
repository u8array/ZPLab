// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { useState } from "react";
import { render, cleanup, fireEvent, act } from "@testing-library/react";
import { StoredFormatField } from "./StoredFormatField";
import { fallbackTranslations as en } from "../../locales";

afterEach(cleanup);

function Spy({ initial, log }: { initial?: string; log: (string | undefined)[] }) {
  const [path, setPath] = useState<string | undefined>(initial);
  return (
    <StoredFormatField
      path={path}
      locked={false}
      onChange={(next) => {
        log.push(next);
        setPath(next);
      }}
    />
  );
}

const nameInput = (r: ReturnType<typeof render>) => r.container.querySelector("input") as HTMLInputElement;

describe("StoredFormatField", () => {
  it("writes a drive, a sanitized name and the fixed extension", () => {
    const log: (string | undefined)[] = [];
    const r = render(<Spy log={log} />);
    fireEvent.change(nameInput(r), { target: { value: "job-1 x" } });
    expect(log).toEqual(["E:JOB1X.ZPL"]);
    expect(nameInput(r).value).toBe("JOB1X");
  });

  it("caps the name at what ^DF stores, keeps a long imported name, and clears the field when an empty name is left", () => {
    const log: (string | undefined)[] = [];
    const r = render(<Spy initial="R:ABCDEFGHIJKL.ZPL" log={log} />);
    expect(nameInput(r).value).toBe("ABCDEFGHIJKL");
    fireEvent.change(nameInput(r), { target: { value: "ABCDEFGHIJKLMNOPQ" } });
    fireEvent.change(nameInput(r), { target: { value: "" } });
    expect(log).toEqual(["R:ABCDEFGHIJKLMNOP.ZPL"]);
    fireEvent.blur(nameInput(r));
    expect(log).toEqual(["R:ABCDEFGHIJKLMNOP.ZPL", undefined]);
  });

  it("clears the field where Enter confirms the empty name", () => {
    const log: (string | undefined)[] = [];
    const r = render(<Spy initial="R:JOB.ZPL" log={log} />);
    nameInput(r).focus();
    fireEvent.change(nameInput(r), { target: { value: "" } });
    fireEvent.keyDown(nameInput(r), { key: "Enter" });
    expect(log).toEqual([undefined]);
  });

  it("keeps the path where the emptied name is typed again before the field is left", () => {
    const log: (string | undefined)[] = [];
    const r = render(<Spy initial="R:JOB.ZPL" log={log} />);
    fireEvent.change(nameInput(r), { target: { value: "" } });
    fireEvent.change(nameInput(r), { target: { value: "J" } });
    fireEvent.blur(nameInput(r));
    expect(log).toEqual(["R:J.ZPL"]);
  });

  it("shows the path it stores under and survives a cleared name", () => {
    const log: (string | undefined)[] = [];
    const r = render(<Spy initial="R:JOB.ZPL" log={log} />);
    expect(r.getByText("R:JOB.ZPL")).toBeTruthy();
    act(() => {
      fireEvent.click(r.getByRole("button", { name: en.template.clear }));
    });
    expect(r.getByText(en.template.notStored)).toBeTruthy();
    fireEvent.change(nameInput(r), { target: { value: "NEW" } });
    expect(log).toEqual([undefined, "R:NEW.ZPL"]);
  });

  it("explains the field in a tooltip on the label, not in a paragraph", () => {
    const r = render(<Spy log={[]} />);
    expect(r.queryByText(en.label.storedFormatHint)).toBeNull();
    act(() => {
      fireEvent.focus(r.getByText(en.template.onPrinter));
    });
    expect(r.getByRole("tooltip").textContent).toBe(en.label.storedFormatHint);
  });
});
