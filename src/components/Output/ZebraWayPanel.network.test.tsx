// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act, fireEvent } from "@testing-library/react";
import type * as ZebraPrint from "../../lib/zebraPrint";
import { WayPanel } from "./ZebraWayPanel.testkit";
import { useLabelStore } from "../../store/labelStore";
import { DEFAULT_PRINT_TARGET } from "../../lib/printTarget";
import { fallbackTranslations as en } from "../../locales";

const sendViaNetwork = vi.fn<typeof ZebraPrint.sendViaNetwork>();
vi.mock("../../lib/zebraPrint", async (importOriginal) => ({ ...(await importOriginal<typeof ZebraPrint>()), sendViaNetwork: (...args: Parameters<typeof ZebraPrint.sendViaNetwork>) => sendViaNetwork(...args) }));

afterEach(cleanup);

beforeEach(() => {
  act(() => {
    useLabelStore.setState({ dataset: null, columnMapping: null, printTarget: { ...DEFAULT_PRINT_TARGET, host: "10.0.0.9" } });
  });
});

async function sent(result: ZebraPrint.NetworkPrintResult) {
  sendViaNetwork.mockResolvedValue(result);
  const r = render(<WayPanel way="network" zpl={() => "^XA^XZ"} />);
  await act(async () => {
    fireEvent.click(r.getByText(en.zebraPrint.send));
  });
  return r;
}

describe("ZebraWayPanel on the network way", () => {
  it("shows a send the browser cannot confirm as unconfirmed", async () => {
    const r = await sent({ kind: "no_response" });
    const status = r.getByText(en.zebraPrint.noReply);
    expect(status.getAttribute("role")).toBe("status");
    expect(status.className).toContain("text-yellow-400");
  });
});
