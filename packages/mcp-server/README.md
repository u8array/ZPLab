# @zplab/mcp-server

An MCP server that lets an assistant build ZPLab label drafts and turn them into ZPL.

## Tools

- `get_schema`: list the supported object types and their props.
- `create_draft`: build a design file from a size and a list of objects, with preflight warnings, per-object bounds, and bbox overlaps.
- `validate_draft`: parse a design file and return schema errors, preflight warnings, per-object bounds, and bbox overlaps.
- `export_zpl`: parse a design file and return its generated ZPL. With `placeholders`, it returns a template for a host system to fill, see [Placeholder export](#placeholder-export).
- `validate_zpl`: parse raw ZPL (one page per `^XA` block) and report object/page count, detected label, parser findings, preflight warnings, per-object bounds, and bbox overlaps.
- `import_zpl`: parse raw ZPL into an editable design file (one page per `^XA` block, overlays preserved for verbatim re-export) plus parser findings, per-object bounds, and bbox overlaps.
- `patch_design`: apply update, add, remove and variable-edit operations to a design file without rebuilding it.
- `open_in_app`: push a design file into the running ZPLab desktop app. Only registered when the app spawned the server (HTTP mode), so it is absent over stdio.
- `get_current_design`: read back the design currently open in the desktop app, with render-measured bounds (nothing `approx`). App-spawned HTTP mode only.
- `edit_design`: apply the operations `patch_design` takes to the design open in the desktop app. The app edits in place and the whole call is one undo step. App-spawned HTTP mode only.
- `raster_image`: turn a data URL image into a placeable 1-bit graphic object. App-spawned HTTP mode only.

Bounds are dots (visual top-left); `approx` marks headless estimates (barcode
footprints and single-line text), not render-measured. Overlaps are raw bbox
intersections, not errors: a frame/reverse box overlaps its contents by design.
Geometry is bounded on hostile input: a page past 2000 objects skips its
geometry and overlaps are capped, both flagged by `geometryTruncated`. Raw ZPL
over 256 KB is rejected (`ok: false`).

## Placeholder export

With `placeholders`, `export_zpl` returns a template for a host system. Each variable is written as the pattern around its name, in a plain `^FD` without `^FN` or `^FE`. The `*` in `pattern` stands for the name. `pattern` is optional and defaults to `{{*}}`.

```
{ "designFile": { ... }, "placeholders": { "pattern": "${*}" } }
```

With this pattern, a field that holds only the variable `lot` is written as `^FD${lot}^FS`.

- The template comes back in `zpl`. An empty `placeholders` object selects the default pattern.
- `placeholders` and `batch` exclude each other. A request with both is refused, and the refusal names the conflict in `optionIssue`.
- For a refused pattern, `patternIssue` names the reason.
- For a refused design, `export_zpl` returns no ZPL. `refusals` holds one entry for each reason, each with a `kind` and with `pageIndex`, `objectId` and `variable` where they apply. The entry at each index of `refusals` describes the message at the same index of `errors`.
- `warnings` come from the preflight check, run with the default values of the variables. They include warnings for fields whose default value the host must write in another form or keep free of a character.
- The export regenerates every page from its objects. For each page that still holds source from an import, `notes` carries one entry that names the page.

[Export with placeholders](../../README.md#export-with-placeholders) in the main README lists what the host must do and which designs are refused.

## Run

```
pnpm --filter @zplab/mcp-server exec tsx src/index.ts
```

Default transport is stdio. Passing `--http` serves the Streamable HTTP transport
instead, bound to `127.0.0.1` only:

```
pnpm --filter @zplab/mcp-server exec tsx src/index.ts --http --port 4923 --token <token>
```

`--port` and `--token` are both required with `--http`. Every request must carry
`Authorization: Bearer <token>`; loopback-only binding plus Origin/Host checks
guard against local drive-by and DNS-rebinding.

## MCP client config

Most MCP clients (Claude Desktop and others) accept this `mcpServers` shape:

```json
{
  "mcpServers": {
    "zplab": {
      "command": "pnpm",
      "args": ["--filter", "@zplab/mcp-server", "exec", "tsx", "src/index.ts"],
      "cwd": "/path/to/zpl_label_designer"
    }
  }
}
```
