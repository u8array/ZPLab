import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { isAppAttached, requestCurrentDesign, requestEditDesign, requestOpenDraft, requestRaster } from "./appBridge.js";
import { registerPrompts } from "./prompts.js";
import { buildCurrentDesignResult, buildEditDesignResult, rasterImageResult, rasterImageShape } from "./appResults.js";
import {
  createDraft,
  createDraftShape,
  designFileEnvelopeSchema,
  exportZplInputSchema,
  exportZpl,
  getSchema,
  importZpl,
  INSIDE_DESIGN_FILE,
  INSIDE_OBJECT_ENTRY,
  openInApp,
  patchDesign,
  patchDesignShape,
  patchOperationsSchema,
  strictInput,
  validateDraft,
  validateZpl,
  zplInputShape,
} from "@zplab/headless";

export interface BuildServerOptions {
  /** This transport can reach a desktop window. HTTP only: the app tools talk
   *  over stdout event lines, which in stdio mode IS the protocol. */
  hosted?: boolean;
}

const NO_WINDOW = {
  ok: false,
  errors: ["No ZPLab window is connected to this server."],
};

/** Mid-grey: what the app's own image import uses. */
const DEFAULT_RASTER_THRESHOLD = 128;

// Compact on purpose: pretty-printing inflates every tool result by ~45%
// whitespace tokens the model does not need.
const json = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

/** The window tools exist only on a hosted transport, so a stdio client
 *  must not be promised tools its server never registers. */
const WINDOW_TOOL_INSTRUCTIONS =
  "These tools reach the desktop window and answer with a reason when none " +
  "is connected: get_current_design reads the open design including the user's " +
  "own edits, edit_design changes it in place with operations, open_in_app " +
  "replaces it with a design file, and " +
  "raster_image turns a data: URL into a placeable 1-bit graphic. " +
  "Open the session with get_current_design. " +
  "Tell the user the label size and dpmm, which the reply carries in designFile.label. " +
  "The object count is the number of bounds rows, and those cover the printing objects only. " +
  "If no window is connected, tell the user and keep to the design-file tools. " +
  "Offer once to edit that design or to start a new one. " +
  "From then on apply every change to the open design with edit_design, without asking " +
  "again, because each call is one undo step the user can reverse. " +
  "Ask before open_in_app, because it replaces the open design. " +
  "A user who chose to start a new one in that first offer has already confirmed it.";

/** Workflow recipe the host injects at initialize, so a session starts
 *  pre-trained instead of discovering it by trial. */
export const SERVER_INSTRUCTIONS =
  "ZPLab builds Zebra ZPL label designs. Call get_schema before you build or edit " +
  "anything, to learn the object types and their props. Build a design with create_draft (x/y in dots " +
  "from the top-left origin; props merge over defaults), then read the returned " +
  "warnings, bounds, and overlaps and iterate until nothing unintended remains. " +
  "Values that differ per printed label belong in `variables`, referenced from " +
  "content as «name», so one design serves many rows. " +
  "Bounds marked approx are estimates (unrendered content, marker substitution, " +
  "unencodable payloads): keep extra " +
  "clearance around those. Overlaps are neutral facts, not errors: a frame or " +
  "reverse box overlaps its contents by design. Bring existing ZPL through " +
  "import_zpl (editable design file) or validate_zpl (lint only). Editing a " +
  "design file you hold goes through patch_design rather than a rebuild, so the " +
  "parts you are not changing stay as they are. export_zpl returns the final ZPL. " +
  "With `placeholders` it returns ZPL in which each variable is a placeholder for a host system to fill.";

/** Single tool definition shared by the stdio and HTTP entry points. */
export function buildServer(options: BuildServerOptions = {}): McpServer {
  // Display identity the MCP client shows; matches the config-snippet key.
  const server = new McpServer(
    { name: "zplab", version: "0.0.0" },
    {
      instructions:
        options.hosted === true
          ? `${SERVER_INSTRUCTIONS} ${WINDOW_TOOL_INSTRUCTIONS}`
          : SERVER_INSTRUCTIONS,
    },
  );

  registerPrompts(server, options.hosted === true);

  server.registerTool(
    "create_draft",
    {
      title: "Create ZPLab draft",
      description:
        "Build a ZPLab design from a size, a list of objects and optional " +
        "variables. Returns the parseable design file, preflight warnings, " +
        "per-object bounds (dots), and bbox overlaps. Declare every value that " +
        "changes per print as a variable and reference it in content as " +
        "«name»; it becomes a ^FN slot the user can fill from a data " +
        "source. Call get_schema for object types.",
      inputSchema: strictInput(createDraftShape, INSIDE_OBJECT_ENTRY),
    },
    async (args) => json(createDraft(args)),
  );

  server.registerTool(
    "validate_draft",
    {
      title: "Validate ZPLab draft",
      description:
        "Parse a design file and return schema errors, preflight warnings, per-object " +
        "bounds (dots), and bbox overlaps.",
      inputSchema: strictInput(designFileEnvelopeSchema.shape, INSIDE_DESIGN_FILE),
    },
    async ({ designFile }) => json(validateDraft(designFile)),
  );

  server.registerTool(
    "patch_design",
    {
      title: "Edit a ZPLab design",
      description:
        "Change an existing design instead of rebuilding it: update (positions " +
        "and merged props), remove or add objects by id, and addVariable / " +
        "updateVariable / removeVariable for the design's variables (a rename " +
        "rewrites the «markers» that reference it). Ids come from any report's " +
        "bounds. Adding or removing an object or a variable, or changing a " +
        "variable's default, drops the affected pages' captured import bytes " +
        "(a note says so) and the model re-emits them; an " +
        "update keeps them and replays around the edited field. " +
        "Returns the edited design file plus fresh warnings, bounds and overlaps.",
      inputSchema: strictInput(patchDesignShape, INSIDE_DESIGN_FILE),
    },
    async ({ designFile, operations }) => json(patchDesign(designFile, operations)),
  );

  server.registerTool(
    "export_zpl",
    {
      title: "Export ZPL",
      description:
        "Parse a design file and return its generated ZPL: plain printer bytes, or with " +
        "ZPLab's ^FX metadata when `metadata` is true (lossless re-import). With `batch`, one page " +
        "is stored as a format and recalled once per row, bound by the file's csvMapping: the page " +
        "batch.formatPath names, else the sole page with storedFormatPath, else the only page. " +
        "Other pages are left out and noted. A page whose storedFormatDelivery is setup or printer " +
        "is recalled instead of stored, as the app's own export does; the field is set in the app, not by create_draft. " +
        "A page's hostCommands are asked once per batch job, ahead of its fields. ^HV rides with the fields. A job that stores the format keeps it there. Where the printer already holds the format, every recall block asks it. " +
        "With `placeholders`, the result is ZPL for a host system to fill and not a label to print as it is. " +
        "Each variable stands as a placeholder such as {{name}}, which the host replaces with its value before it prints. " +
        "The host must escape each value the way its field reads it, such as for ^FB, for ^TB or for a Code 128 without a mode. " +
        "Into a GS1-128 the host must write the whole GS1 data in the form of the ^BC mode D. " +
        "A value must not contain ^, ~ or a control character, because the field has no ^FH. " +
        "An object or a page that a placeholder cannot carry is refused. `refusals` names each reason with a kind. " +
        "A refused pattern comes back with `patternIssue`. `placeholders` and `batch` exclude each other, and `optionIssue` says so.",
      inputSchema: strictInput(exportZplInputSchema.shape, INSIDE_DESIGN_FILE),
    },
    async ({ designFile, metadata, batch, placeholders }) => json(exportZpl(designFile, { metadata, batch, placeholders })),
  );

  server.registerTool(
    "validate_zpl",
    {
      title: "Validate raw ZPL",
      description:
        "Parse a raw ZPL stream (one page per ^XA block) and report it: object/page " +
        "count, detected label, parser findings (unknown/partial/skipped/host-answered " +
        "commands, fields the printer discards for a missing ^FS), preflight warnings, " +
        "per-object bounds (dots), and bbox overlaps. A stream that stores a format with ^DF, declares " +
        "^FN fields in it and recalls it with ^XF once per row reports the rows' headers and count as `batch`. " +
        "widthMm/heightMm are fallbacks for streams without ^PW/^LL.",
      inputSchema: strictInput(zplInputShape),
    },
    async ({ zpl, dpmm, widthMm, heightMm }) => json(validateZpl(zpl, dpmm, widthMm, heightMm)),
  );

  server.registerTool(
    "import_zpl",
    {
      title: "Import raw ZPL",
      description:
        "Parse a raw ZPL stream into an editable design file (one page per ^XA block; " +
        "feed it to export_zpl or open_in_app) plus parser findings (including fields the " +
        "printer discards for a missing ^FS, which the design omits), per-object bounds " +
        "(dots), and bbox overlaps. Size falls back to the caller's hints then 100x50mm. " +
        "Right-justified z=1 1D barcodes (^FO/^FT) are normalised to top-left x (bwip-" +
        "measured, same as the app import) and enable the label's emit1dZJustify gate. " +
        "A stream that stores a format with ^DF, declares ^FN fields in it and recalls it with ^XF " +
        "once per row folds those rows into `batch` bound by a csvMapping. Other pages stay pages. " +
        "Host commands such as ~HS stay on their page as hostCommands and are reported as hostQuery. " +
        "Hand batch to export_zpl.",
      inputSchema: strictInput(zplInputShape),
    },
    async ({ zpl, dpmm, widthMm, heightMm }) => json(importZpl(zpl, dpmm, widthMm, heightMm)),
  );

  server.registerTool(
    "get_schema",
    {
      title: "Get object schema",
      description: "List supported object types and their props for building a draft.",
      inputSchema: strictInput({}),
    },
    async () => json(getSchema()),
  );

  // Listed whenever the transport could reach a window, not only once one has:
  // a client that connected during startup would otherwise cache a tool list it
  // never sees updated (stateless transport, so listChanged reaches nobody).
  if (options.hosted) {
    server.registerTool(
      "open_in_app",
      {
        title: "Open draft in ZPLab",
        description:
          "Push a design file into the running ZPLab desktop app and wait for the " +
          "app to confirm. This REPLACES whatever the user has open and clears " +
          "their undo history, so ask before calling it; the reply reports how " +
          "many objects were displaced. The app keeps the displaced design so the user can " +
          "restore it. When `replaced.restorable` is false it could not keep it, so tell the " +
          "user the replace is final.",
        inputSchema: strictInput(designFileEnvelopeSchema.shape, INSIDE_DESIGN_FILE),
      },
      async ({ designFile }) => {
        if (!isAppAttached()) return json(NO_WINDOW);
        const result = openInApp(designFile);
        if (!result.ok) return json(result);
        const receipt = await requestOpenDraft(result.designFile);
        if (receipt === null) {
          // The app applies before it confirms (see OPEN_DRAFT_TIMEOUT_MS); a
          // blind retry on this null could apply the push twice.
          return json({
            ok: false,
            errors: [
              "The ZPLab app did not confirm the draft. It may still have been applied; check get_current_design before retrying.",
            ],
          });
        }
        if (!receipt.ok) return json({ ok: false, errors: [receipt.error ?? "rejected"] });
        // A bare success would hide that a document was displaced.
        return json({
          ok: true,
          replaced: { objects: receipt.replacedObjects ?? 0, undoHistoryCleared: true, restorable: receipt.restorable ?? false },
        });
      },
    );

    server.registerTool(
      "edit_design",
      {
        title: "Edit the open design in ZPLab",
        description:
          "Apply operations to the design the user has open in the ZPLab desktop app. " +
          "The operations are patch_design's, but no design file travels: the app edits " +
          "its live document. The user's undo history survives and the whole call is one " +
          "undo step. All or nothing: a refused operation leaves the design untouched. " +
          "The reply is the bounds report the app measured, not a design file. Use this " +
          "for every change to an open design, and open_in_app only when replacing it wholesale.",
        inputSchema: strictInput({ operations: patchOperationsSchema }),
      },
      async ({ operations }) => {
        if (!isAppAttached()) return json(NO_WINDOW);
        const receipt = await requestEditDesign(operations);
        if (receipt === null) {
          return json({
            ok: false,
            errors: ["The ZPLab app did not confirm the edit. It may still have been applied; check get_current_design before retrying."],
          });
        }
        return json(buildEditDesignResult(receipt, operations));
      },
    );

    server.registerTool(
      "raster_image",
      {
        title: "Rasterize an image for a label",
        description:
          "Turn an image (data: URL, e.g. a logo you fetched) into a 1-bit ZPL " +
          "graphic at the given width in dots. Returns an image object to place " +
          "via create_draft or patch_design. Fetch the bytes yourself and pass " +
          "them here; the app renders them, it does not download anything.",
        inputSchema: strictInput(rasterImageShape),
      },
      async ({ dataUrl, widthDots, threshold }) => {
        if (!isAppAttached()) return json(NO_WINDOW);
        const used = threshold ?? DEFAULT_RASTER_THRESHOLD;
        const response = await requestRaster(dataUrl, widthDots, used);
        if (response === null) {
          return json({ ok: false, errors: ["The ZPLab app did not answer the raster request."] });
        }
        return json(rasterImageResult(response, used));
      },
    );

    server.registerTool(
      "get_current_design",
      {
        title: "Get current ZPLab design",
        description:
          "Read the design currently open in the ZPLab desktop app: the design file " +
          "plus print-true bounds and overlaps (barcodes probed at print scale; text " +
          "and images use the app's render measurements). Only available while a " +
          "ZPLab window is connected.",
        inputSchema: strictInput({}),
      },
      async () => {
        if (!isAppAttached()) return json(NO_WINDOW);
        const response = await requestCurrentDesign();
        if (response === null) {
          return json({ ok: false, errors: ["The ZPLab app did not respond."] });
        }
        return json(buildCurrentDesignResult(response));
      },
    );
  }

  return server;
}
