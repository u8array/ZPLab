import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer, SERVER_INSTRUCTIONS } from "./server";
import { demoLabel, reshapedDemoLabel } from "@zplab/headless/testing";

async function connect(hosted = false): Promise<Client> {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([buildServer({ hosted }).connect(serverT), client.connect(clientT)]);
  return client;
}

describe("server handshake", () => {
  it("delivers the workflow instructions at initialize", async () => {
    const client = await connect();
    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    expect(SERVER_INSTRUCTIONS).toContain("get_schema");
  });

  it("returns tool results as compact JSON (no pretty-print whitespace)", async () => {
    const client = await connect();
    const res = (await client.callTool({
      name: "get_schema",
      arguments: {},
    })) as { content: { type: string; text: string }[] };
    const text = res.content[0]?.text ?? "";
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toMatch(/\n\s+/);
  });
});

const call = async (client: Client, name: string, args: Record<string, unknown>) => {
  try {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { refused: res.isError === true, text: res.content[0]?.text ?? "" };
  } catch (e) {
    return { refused: true, text: e instanceof Error ? e.message : String(e) };
  }
};

describe("an argument at the wrong level", () => {
  it("is refused by name, with where it belongs, instead of failing the fields that were sent", async () => {
    // Replays the ticket: the design's fields landed next to designFile.
    const spilled = await call(await connect(true), "validate_draft", { designFile: { pages: [] }, schemaVersion: 6, variables: [], widthMm: 100, heightMm: 60 });
    expect(spilled.refused).toBe(true);
    for (const key of ["schemaVersion", "variables", "widthMm", "heightMm"]) expect(spilled.text).toContain(`"${key}"`);
    expect(spilled.text).toContain("go inside designFile.");
    expect(spilled.text).not.toContain("Invalid option");
  });

  it("names a stray key on create_draft and on a tool that takes nothing", async () => {
    const client = await connect(true);
    const draft = await call(client, "create_draft", { widthMm: 50, heightMm: 30, dpmm: 8, objects: [], content: "hi" });
    expect(draft.refused).toBe(true);
    expect(draft.text).toContain('unknown argument "content". This tool takes widthMm, heightMm, dpmm, storedFormatPath, objects, variables. An object\'s fields go inside its entry in objects.');
    const bare = await call(client, "get_schema", { verbose: true });
    expect(bare.refused).toBe(true);
    expect(bare.text).toContain("takes no arguments");
  });

  it("holds one level down too, where the hint sends the model", async () => {
    const client = await connect(true);
    const entry = await call(client, "create_draft", { widthMm: 50, heightMm: 30, dpmm: 8, objects: [{ type: "text", x: 1, y: 1, content: "hi" }] });
    expect(entry.refused).toBe(true);
    expect(entry.text).toContain('unknown key "content". An object entry takes');
    expect(entry.text).toContain("go inside props.");
    const op = await call(client, "patch_design", { designFile: { schemaVersion: 6, label: { widthMm: 50, heightMm: 30, dpmm: 8 }, pages: [{ objects: [] }] }, operations: [{ op: "update", id: "t", content: "NEU" }] });
    expect(op.refused).toBe(true);
    expect(op.text).toContain('unknown key "content". An update op takes');
    const variable = await call(client, "create_draft", { widthMm: 50, heightMm: 30, dpmm: 8, objects: [], variables: [{ name: "P", value: "x" }] });
    expect(variable.refused).toBe(true);
    expect(variable.text).toContain('unknown key "value". A variable takes name, defaultValue, fnNumber, comment, prompt.');
  });

  it("is what every tool's published schema says too, down to the object entry", async () => {
    const { tools } = await (await connect(true)).listTools();
    expect(tools).toHaveLength(11);
    for (const tool of tools) expect((tool.inputSchema as { additionalProperties?: boolean }).additionalProperties, tool.name).toBe(false);
    const draft = tools.find((t) => t.name === "create_draft")?.inputSchema as unknown as { properties: { objects: { items: { additionalProperties?: boolean } } } };
    expect(draft.properties.objects.items.additionalProperties).toBe(false);
  });
});

describe("the designFile argument", () => {
  const envelopeTools = ["validate_draft", "patch_design", "export_zpl", "open_in_app"];

  it("is listed as object or string on every envelope tool", async () => {
    const { tools } = await (await connect(true)).listTools();
    for (const name of envelopeTools) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      const schema = tool?.inputSchema as { properties: Record<string, { anyOf?: { type: string }[] }> };
      expect(schema.properties.designFile?.anyOf?.map((v) => v.type), name).toEqual(["object", "string"]);
    }
  });

  it("passes the MCP input check as a string and reads the design", async () => {
    const client = await connect();
    const res = (await client.callTool({
      name: "validate_draft",
      arguments: { designFile: JSON.stringify(demoLabel) },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(res.isError).toBeFalsy();
    const body = JSON.parse(res.content[0]?.text ?? "{}") as { ok: boolean; bounds: { objectId: string }[] };
    expect(body.ok).toBe(true);
    expect(body.bounds.map((b) => b.objectId)).toEqual(["titel", "preis", "hinweis", "ean", "rueck"]);
  });
});

describe("prepared workflows", () => {
  const names = async (hosted: boolean) =>
    (await (await connect(hosted)).listPrompts()).prompts.map((p) => p.name);

  it("offers the standalone ones without a window", async () => {
    expect(await names(false)).toEqual(["gs1_trade_item", "label_from_zpl"]);
  });

  it("adds the window-bound ones once a window is attached", async () => {
    expect(await names(true)).toContain("edit_open_label");
    expect(await names(true)).toContain("label_with_logo");
  });

  it("fills an argument into the message it hands the agent", async () => {
    const client = await connect(false);
    const got = await client.getPrompt({ name: "gs1_trade_item", arguments: { gtin: "4012345123456" } });
    const first = got.messages[0]?.content;
    expect(first?.type === "text" ? first.text : "").toContain("4012345123456");
  });
});

describe("a stdio server", () => {
  it("does not promise the window tools it never registers", () => {
    for (const tool of ["get_current_design", "edit_design", "open_in_app", "raster_image"]) {
      expect(SERVER_INSTRUCTIONS).not.toContain(tool);
    }
  });
});

describe("a hosted server", () => {
  it("names every window tool in its instructions", async () => {
    const instructions = (await connect(true)).getInstructions() ?? "";
    for (const tool of ["get_current_design", "edit_design", "open_in_app", "raster_image"]) expect(instructions).toContain(tool);
  });

  it("opens the session by reading the screen once and stops asking after that", async () => {
    const instructions = (await connect(true)).getInstructions() ?? "";
    expect(instructions).toContain("Open the session with get_current_design");
    expect(instructions).toContain("bounds rows");
    expect(instructions).toContain("Offer once");
    expect(instructions).toContain("without asking again");
    expect(instructions).toContain("Ask before open_in_app");
  });
});

describe("export_zpl with placeholders", () => {
  interface Answer { ok: boolean; zpl?: string; errors?: string[]; optionIssue?: string; patternIssue?: string; refusals?: unknown[] }
  const exportWith = async (args: Record<string, unknown>) => {
    const r = await call(await connect(), "export_zpl", { designFile: demoLabel, ...args });
    return r.refused ? { thrown: r.text } : { answer: JSON.parse(r.text) as Answer };
  };

  it("lists the option with a string pattern and a description", async () => {
    const { tools } = await (await connect()).listTools();
    const tool = tools.find((t) => t.name === "export_zpl");
    const schema = tool?.inputSchema as unknown as { properties: { placeholders: { type: string; additionalProperties: boolean; description: string; properties: { pattern: { type: string; description: string } } } } };
    expect(schema.properties.placeholders.type).toBe("object");
    expect(schema.properties.placeholders.additionalProperties).toBe(false);
    expect(schema.properties.placeholders.properties.pattern.type).toBe("string");
    expect(schema.properties.placeholders.description).toContain("host system");
    expect(schema.properties.placeholders.properties.pattern.description).toContain("{{*}}");
    expect(tool?.description).toContain("not a label to print as it is");
    expect(SERVER_INSTRUCTIONS).toContain("With `placeholders` it returns ZPL in which each variable is a placeholder");
    expect(tool?.description).toContain("refusals");
  });

  it("writes each variable as a placeholder, double braces by default", async () => {
    const plain = (await exportWith({ placeholders: {} })).answer;
    expect(plain?.ok).toBe(true);
    expect(plain?.zpl).toContain("^FD{{bezeichnung}}^FS");
    expect(plain?.zpl).not.toMatch(/\^F[NE]/);
    expect((await exportWith({ placeholders: { pattern: "<<*>>" } })).answer?.zpl).toContain("^FDPreis: <<preis>>^FS");
  });

  it("refuses a pattern that would start a command and reports its kind", async () => {
    expect((await exportWith({ placeholders: { pattern: "~JA*~" } })).answer).toEqual({ ok: false, errors: ["placeholders.pattern must not contain ^ or ~"], patternIssue: "commandChar" });
  });

  it("refuses a pattern that is not a string and names its path", async () => {
    const r = await exportWith({ placeholders: { pattern: 7 } });
    expect(r.answer).toBeUndefined();
    expect(r.thrown).toContain("placeholders");
    expect(r.thrown).toContain("pattern");
  });

  it("refuses the option as a flag and names a key it does not take", async () => {
    expect((await exportWith({ placeholders: true })).thrown).toContain("placeholders");
    expect((await exportWith({ placeholders: { patern: "<<*>>" } })).thrown).toContain('unknown key "patern". placeholders takes pattern.');
  });

  it("refuses the option together with a batch", async () => {
    expect((await exportWith({ placeholders: {}, batch: { headers: ["preis"], rows: [["1,99"]] } })).answer).toEqual({
      ok: false,
      errors: ["placeholders and batch exclude each other, as a batch fills in the values that placeholders leave to the host"],
      optionIssue: "placeholdersWithBatch",
    });
  });

  it("refuses a design it cannot carry and reports each refusal as a kind", async () => {
    const r = (await exportWith({ designFile: reshapedDemoLabel, placeholders: {} })).answer;
    expect(r?.ok).toBe(false);
    expect(r?.refusals).toEqual([{ pageIndex: 0, objectId: "kurz", kind: "reshapedData" }]);
    expect(r?.errors?.[0]).toMatch(/^page 1, kurz: /);
    expect(r).not.toHaveProperty("zpl");
    expect((await exportWith({ designFile: reshapedDemoLabel })).answer?.ok).toBe(true);
  });

  it("names the kept metadata or the ZPL as the place a pattern occurs outside the fields", async () => {
    expect((await exportWith({ placeholders: { pattern: "{*}" }, metadata: true })).answer?.refusals).toEqual([{ kind: "patternInMetadata" }]);
    expect((await exportWith({ placeholders: { pattern: "{*}" } })).answer?.ok).toBe(true);
    expect((await exportWith({ placeholders: { pattern: "FO*%" }, metadata: true })).answer?.refusals).toEqual([{ kind: "patternInZpl" }]);
  });
});
