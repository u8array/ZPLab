# ZPLab

<img src="public/favicon.png" alt="ZPLab logo" width="64" align="right" />

[![Deploy](https://github.com/u8array/ZPLab/actions/workflows/deploy.yml/badge.svg?branch=prod)](https://github.com/u8array/ZPLab/actions/workflows/deploy.yml?query=branch%3Aprod)
[![CI](https://github.com/u8array/ZPLab/actions/workflows/pr.yml/badge.svg)](https://github.com/u8array/ZPLab/actions/workflows/pr.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

ZPLab is a visual label designer and ZPL editor for ZPL-compatible printers, available in the browser or as a desktop app.

Drag objects onto the canvas, edit their properties, then copy or export the ZPL. Imported ZPL stays editable source.

**[Try it](https://app.zplab.org/)** · [Download](#download) · [Getting started](#getting-started) · [Working with ZPL](#working-with-zpl) · [Self-hosting](#self-hosting) · [Report an issue](https://github.com/u8array/ZPLab/issues)

> **Disclaimer:** This is an independent open-source tool, not affiliated with, endorsed by or associated with Zebra Technologies Corp. Zebra is a trademark of Zebra Technologies Corp. All other trademarks belong to their owners.

---

<a href="docs/screenshot-light.png">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-light.png">
    <img alt="ZPLab with a release label on the canvas, the object palette on the left and the Properties tab on the right" src="docs/screenshot-light.png">
  </picture>
</a>

<table>
  <tr>
    <td width="33%">
      <a href="docs/screenshot-source-light.png">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-source-dark.png">
          <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-source-light.png">
          <img alt="The ZPL panel under the canvas, with the command list on the left, the code in the middle and the ZPL reference on the right" src="docs/screenshot-source-light.png">
        </picture>
      </a>
    </td>
    <td width="33%">
      <a href="docs/screenshot-settings-light.png">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-settings-dark.png">
          <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-settings-light.png">
          <img alt="The Settings dialog on the Per Label tab, with the media and feed options" src="docs/screenshot-settings-light.png">
        </picture>
      </a>
    </td>
    <td width="33%">
      <a href="docs/screenshot-adopt-light.png">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-adopt-dark.png">
          <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-adopt-light.png">
          <img alt="The Printer settings dialog, listing the values read from the printer next to those of the app" src="docs/screenshot-adopt-light.png">
        </picture>
      </a>
    </td>
  </tr>
  <tr>
    <td align="center"><b>ZPL panel</b> with command list and reference</td>
    <td align="center"><b>Settings</b> for media, print quality and output</td>
    <td align="center"><b>Adopt from printer</b> reads the printer's own settings</td>
  </tr>
</table>

---

## Features

- Visual canvas with layers, alignment guides, text, serial counters, 28 barcode symbologies, shapes, images and graphic symbols
- Editable ZPL source and a reference for every ZPL II command
- Variables, CSV, Excel and database batches
- GS1 and EAN/UPC content builders with validation
- Content builder for QR, Data Matrix and Aztec: plain text, URLs, Wi-Fi, contacts, email, phone, SMS and coordinates, plus GS1 Digital Links on QR and Data Matrix
- 33 interface languages, light and dark theme
- MCP server on desktop for a local AI assistant

## Download

| Platform | [v0.10.0](https://github.com/u8array/ZPLab/releases/tag/v0.10.0) |
|---|---|
| Windows | [x64 installer](https://github.com/u8array/ZPLab/releases/download/v0.10.0/ZPLab_0.10.0_x64-setup.exe) |
| macOS | [Apple Silicon](https://github.com/u8array/ZPLab/releases/download/v0.10.0/ZPLab_0.10.0_aarch64.dmg) · [Intel](https://github.com/u8array/ZPLab/releases/download/v0.10.0/ZPLab_0.10.0_x64.dmg) |
| Linux | [AppImage](https://github.com/u8array/ZPLab/releases/download/v0.10.0/ZPLab_0.10.0_amd64.AppImage) · [deb](https://github.com/u8array/ZPLab/releases/download/v0.10.0/ZPLab_0.10.0_amd64.deb) · [rpm](https://github.com/u8array/ZPLab/releases/download/v0.10.0/ZPLab-0.10.0-1.x86_64.rpm) |
| Web (self-hosted) | [zip](https://github.com/u8array/ZPLab/releases/download/v0.10.0/ZPLab_0.10.0_web.zip) · [Docker](#self-hosting) |

On macOS, the first launch may be blocked. Allow ZPLab under **System Settings → Privacy & Security**.

On Windows, SmartScreen warns when you first run the unsigned installer. Choose **More info**, then **Run anyway**.

## Getting started

### 1. Set up the label

Click the empty canvas to deselect everything, then set the label size and print resolution in the **Properties** tab. The web app also shows them in the header.

Match the print resolution to your printer, 8 dpmm on most models: 6 dpmm (152 dpi), 8 dpmm (203 dpi), 12 dpmm (300 dpi) or 24 dpmm (600 dpi).

### 2. Add objects

Drag items from the object palette onto the canvas, or double-click an item to add it at the centre.

<details>
<summary>Barcodes in the palette</summary>

**1D Linear:** Code 128, GS1-128, Code 39, Code 93, EAN-13, EAN-8, UPC-A, UPC-E, UPC/EAN extension, GS1 Databar, Interleaved 2 of 5

**2D Matrix:** QR Code, Data Matrix, GS1 DataMatrix, PDF417, MicroPDF417, Aztec, Maxicode, CODABLOCK

**Legacy:** Codabar, Code 11, Code 49, Industrial 2 of 5, Standard 2 of 5, LOGMARS, MSI, Plessey, Planet Code, POSTNET, TLC39

</details>

### 3. Edit properties

Select an object to edit its content, size, font and barcode options in the **Properties** tab.

Select several objects with Shift-click or a lasso. Position and size changes apply to every selected object. A locked object blocks resizing for the selection.

### 4. Print or export

The **ZPL** panel at the bottom shows the generated ZPL, **Copy** puts it on the clipboard. **Output** opens the output dialog. On desktop the panel shows the print target. A click shows its state and offers to read its configuration. The canvas is ZPLab's rendering of the label. A second rendering comes from the preview renderer under **File → Settings… → App → Preview**: the connected printer (desktop) or, with consent, the third-party service [Labelary](https://labelary.com/). **Preview** shows it for comparison.

- **File → Export ZPL:** saves a `.zpl` file, or `.prn` where the save dialog offers file types
- **File → Export with placeholders…:** saves a `.zpl` template for a host system, see [Export with placeholders](#export-with-placeholders)
- **File → Output:** opens the output dialog with two destinations.
  - **Print** sends the code to a Zebra over the network, through the Zebra Browser Print agent in the browser, or through the system spooler or USB on desktop. Its **Other printer** way renders the label and hands it to the operating system's print dialog, which reaches any printer with a driver. Its **Renderer** select picks the preview renderer. On desktop, **Check printer** asks the printer for its state over the network or USB.
  - **File** writes a **PDF** with one page per label page, rendered by the chosen **Renderer**. The **Scope** option **One label per data row** needs a renderer other than **Built-in** and holds one page per row. **PNG** saves the canvas drawing of the current label.

### 5. Save the design

**File → Save design** writes a `.json` file with the imported source and the editor settings, that is groups, object names, lock and visibility, export exclusions and variable bindings.

## Working with ZPL

### Editing the ZPL source

The **ZPL** panel highlights syntax and collapses long blocks of image data. Selecting a canvas object marks its ZPL lines. A notice above the code lists commands that change saved printer settings or control the printer.

The **command list** left of the code filters as you search. The **ZPL reference** on the right follows the cursor. Click a command to pin its details. The details also show the syntax, a parameter table and an example where the reference has them. A double-click or the right-click menu inserts the command at the cursor. A chevron folds each pane to a rail. Click the rail to bring it back.

While you edit, the canvas renders the source. Canvas editing and the **Properties** tab are disabled. Page switching stays enabled. The editor refuses source that is too large or has mismatched `^XA`/`^XZ` commands, and marks the mismatches. Click a mark to insert the missing command.

- **Apply** or leaving the panel commits your changes.
- `Esc` or **Cancel** discards them.
- ZPLab asks for confirmation when parsing finds problems, when editor settings would be lost, or when fonts or graphics move into the printer profile. It also asks when you discard a changed source. **Apply** on an emptied source asks whether to start a new design.
- Applying re-imports the ZPL under the [Import guarantees](#import-guarantees).

### Importing existing ZPL

**File → Import ZPL** takes pasted ZPL, a `.zpl` file or a `.prn` file.

Import covers text, barcodes, shapes, label settings and `^FN` fields. Images include printer-stored and compressed graphics. `^FN` slots appear in the **Variables** tab. `^FE` embeds such as `^FD#1#-#2#` import as `«name»` markers. A stream that stores a format with `^DF` and declares `^FN` fields in it opens as that page. Its `^XF` recall blocks that carry only field data become the rows of a dataset, one row per block.

- Unrecognised commands are listed in the import report and do not appear on the canvas.
- Host commands such as `~HS` stay with their page. On the network and USB ways they offer **Query printer**, and the reply opens in the dialog.
- Commands between fields survive export.
- Commands inside a field survive until you edit that object.
- Whole-page regeneration drops every unrecognised command on that page.

### Import guarantees

Export reuses the original source where possible:

- **Unchanged source:** where ZPLab keeps the source, importing and exporting without edits reproduces it byte-for-byte, including fields, label settings, comments, whitespace and unsupported commands.
- **Object edits:** ZPLab generates ZPL for added and changed objects and removes deleted ones. Changing a label setting regenerates every page when it changes the emitted ZPL. So does changing a variable's `^FN` slot number, default value or prompt. Renaming a variable does not.
- **Whole-page regeneration:** some commands affect other fields or must be rewritten on export. The first object edit then regenerates the page. See [the triggers](docs/regeneration-triggers.md).

When the parser cannot match source fields to objects, export regenerates the page from the imported objects and settings. Formatting can change and unsupported commands are dropped. A source saved in an older, incompatible format falls back the same way.

### Variables

The **Variables** tab adds a variable with a name, an `^FN` slot and a default value. Bind it from a field's **Edit content** dialog in the **Properties** tab, opened by the `{x}` button beside the content field. A field holding one variable exports as `^FN`, a variable inside other content as `^FE`.

Fill **Prompt at print** in the **Variables** tab, and the variable asks for its value at print. The prompt allows the letters A to Z, the digits 1 to 9 and spaces. **File → Output** then shows a field for each such variable that the label prints, labelled with the prompt. A variable that a data column fills is not asked. The typed value replaces the default on the canvas, in the preview and in what **File → Output** and **File → Export batch ZPL** produce. It applies until you load another design or reload the app. The **ZPL** panel and **File → Export ZPL** keep the default. It stops applying once the variable's default is edited. It is never saved with the design. A value that would not print correctly gets a warning under its field, for example an empty barcode or one that cannot encode. Enter moves to the next field and starts the output from the last one. At a warning the first Enter stops, and a second Enter continues.

### Export with placeholders

**File → Export with placeholders…** saves the design as a template for a host system such as an ERP. The export writes a placeholder for each variable used in a printed field. Each placeholder stands in a plain `^FD`, without `^FN` or `^FE`. The host replaces each placeholder with a value and prints the result. For a text field that holds only the variable `lot` with the default `A1`, **Export ZPL** writes the first line and the placeholder export writes the second.

```
^FO40,45^A0N,30,0^FN1^FDA1^FS
^FO40,45^A0N,30,0^FD{{lot}}^FS
```

Enter the **Placeholder pattern** in the dialog. The `*` stands for the variable name. The dialog opens with the pattern of the last export. Before the first export and after a reset of the settings it opens with `{{*}}`. The pattern needs exactly one `*` with text before and after it. The text before the `*` is the start of the pattern, and the text after it is the end. The pattern must not contain `^`, `~` or a control character. It holds at most 64 characters. The start and the end may each contain the other only at its very beginning. So `%*%` is allowed and `%%*%` is not.

The export rebuilds each page from its objects and writes `^CI28`. Supply values in UTF-8. Each placeholder carries the current name of its variable. Commands that exist only in the source of an imported page are dropped. The canvas and the preview do not show the exported placeholders. The export does not read the rows of connected data.

Fill the template on the host:

- Replace every placeholder before you print. Replace all placeholders in one pass over the template. Do not replace them one after the other, because a value may hold text that reads as another placeholder.
- Escape each value as its field requires. The placeholder carries no escape. The command before the `^FD` of a placeholder decides which of the rules below applies to it. The escape applies whether the variable fills the field or stands next to fixed text.
  - In a field block with `^FB`, write `a\b` as `a\\b`, a line break as `\&` and a soft hyphen as `\-`.
  - In a text block with `^TB`, write `a<b` as `a<<>b`. A text block has no line break, so write a space.
  - The template writes a Code 128 as `^BC`. **GS1 mode** is a `^BC` with the mode `D`, and **Automatic subset** is a `^BC` with the mode `A`. In a Code 128 without **GS1 mode** and without **Automatic subset**, write every `>` as `>0`, `^` as `><` and `~` as `>=`. The printer reads an unescaped `>` before a digit, `:`, `;`, `<` or `=` as a command of the barcode.
  - In a GS1-128, which is a Code 128 in **GS1 mode**, write every application identifier in parentheses, followed by its data. Write every `>` inside the data as `>0`. Write `>8` between the data of one application identifier and the next application identifier. An application identifier whose first two digits are 00, 01, 02, 03, 04, 11 to 20, 31 to 36 or 41 needs no `>8` after its data. A GTIN, a lot number `A>1` and a serial number give `(01)09506000134352(10)A>01>8(21)S7`. A price per unit `000365` and a lot number `A1` give `(8005)000365>8(10)A1`. After the application identifiers 01, 02 and 03, write all 14 digits of the GTIN, the check digit included. Keep parentheses and spaces out of the data.
  - In a GS1 DataBar Expanded, keep `#` and parentheses out of every value.
- Give each field the form it requires, even where several fields hold the same variable. A Code 128 and a text field take different text for a value with `>`.
- Keep `^`, `~` and control characters out of every value. The escaped forms above are the only exception. The export writes no `^FH` into a field with a placeholder.

The export refuses some designs. The most common reasons are listed below. The dialog lists each reason with the page, the object and the variable where they apply. It shows the page only when the design has several pages.

- **Derived data:** a variable must not sit in a serial counter, a GS1 DataMatrix, a UPC-E or a rotated QR code. It must not be the whole content of a GS1 DataBar Expanded either. ZPLab derives the ZPL of these objects from the value. In a GS1-128, the variable must be the whole content. A MaxiCode in mode 2 or 3 must not hold a variable. Its data needs separators that a host cannot write by replacing text.
- **Variable names:** the name of a variable that a field uses must not contain `^`, `~` or a control character. The name must not contain the start or the end of the pattern. Together with the pattern around it, the name must not form a further start or end. In a field block the name must not contain `\` or a soft hyphen. In a text block a name with a `<` is refused, unless a `>` follows the `<` in the same field before the next `<`.
- **Text and comments:** fixed text in the same field as a variable must not contain `^`, `~` or a control character below the space character, such as a tab. A line break is allowed in a field block and in a text block. No field text and no object comment may contain the start or the end of the pattern.
- **Clocks:** a clock must not share a field with a variable. On a page with a clock, each of the groups `% $ * + =`, `{ < [ ( ?` and `# @ | & !` needs one character that occurs neither in the pattern nor in the clock fields of that page.
- **Pages:** **Labels across** must not be combined with **Each label takes its own values**. A page must not store its format or recall its stored format, and it must not ask for a field with `^HV`. **Home X**, **Home Y** and **Top shift** must not push a field with a variable off the label.
- **Pattern outside the fields:** the start and the end of the pattern must not occur in a command. With **Keep ZPLab metadata in exports** on, they must not occur in the metadata either.

### Fonts

The **Fonts** tab uploads TrueType fonts and assigns their `^CW` alias. On the desktop the tab also offers the fonts installed on this computer.

### Pages

The page controls in the header of the ZPL panel add, switch and remove pages. **File → Add page** adds a page as well. All pages share one size. Export and import treat each page as a separate label.

### Batch printing

**File → Import CSV data** (web) or **File → Connect data** (desktop) loads a CSV. Assign a column to each variable in the mapping dialog. **File → Export batch ZPL** writes one label per row and names the row count. **File → Output** sends the same rows to the printer, and the dialog names the labels it will produce.

The batch stores the page as a format on the printer and recalls it per row. A page that names a stored format keeps that name when the name itself is at most 8 characters. Longer names fall back to `R:LBL.ZPL`. The batch carries only the one page. A stream whose rows or other pages ask the printer something opens as pages instead.

On desktop, **Connect data** also reads an Excel worksheet. **File → Settings… → App → Database connection** loads rows from a read-only SQLite, PostgreSQL or MySQL database, with the password in the OS keychain. The design saves the assignments and the connection.

### Printer settings

**File → Settings… → Per Label** configures media, print quality, output and RFID. The **Setup Script** covers clock, encoding, fonts, printer identity, maintenance, sensors and interfaces.

- The **Objects** group selects the fonts and graphics the **Setup Script** uploads.
- It lists cached images and deletes the unused ones.
- On desktop it reads what the printer holds, so every row says where its file stands. A bar shows how full each drive is. Show a stored graphic or let the printer draw a font sample. Delete objects on the printer.
- Saved designs and label exports exclude **Setup Script** values such as printer name and locale.
- **Clear** resets the **Setup Script** values and keeps the uploads.

The **App → Printer** tab sets how labels are sent and to which printer. On desktop, **Adopt from printer** reads the printer's own settings and asks which of the differing values to adopt. **File → Output** opens with that method selected. The **App → Preview** tab selects the renderer: the connected printer (desktop), Labelary, or **Built-in**. It takes a premium Labelary endpoint and API key. The key is stored in the OS keychain on desktop and in browser storage on the web.

### MCP server

On desktop, **File → Settings… → App → MCP** starts a local MCP server, so an AI assistant can read and edit the open label.

### Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl/⌘+Z` / `Ctrl/⌘+Shift+Z` | Undo / Redo |
| `Ctrl/⌘+Y` | Redo (alternative) |
| `Ctrl/⌘+A` | Select all |
| `Ctrl/⌘+C` / `Ctrl/⌘+V` | Copy / Paste |
| `Ctrl/⌘+D` | Duplicate selection |
| `Ctrl/⌘+G` / `Ctrl/⌘+Shift+G` | Group / Ungroup selection |
| `Ctrl/⌘+L` / `Ctrl/⌘+Shift+L` | Lock / Unlock selection |
| `Del` / `Backspace` | Delete selection |
| Arrow keys | Move by the snap step, 1 dot with snap off |
| `Shift`+Arrow | Move by 10 mm |
| `G` | Toggle grid |
| `S` | Toggle snap |
| `R` | Rotate the view by 90° |
| `Page Up` / `Page Down` | Previous / Next page |
| `Alt/⌥`+click | Cycle selection through stacked objects |
| Scroll, middle mouse or `Space`+drag | Pan canvas |
| `Ctrl/⌘`+Scroll | Zoom |
| `↑` / `↓` in the command list | Move through the list |
| `Enter` in the command list | Insert the highlighted command |
| `Esc` in the command list or the ZPL reference | Follow the cursor again |

## ZPL commands

<!-- coverage:start (generated from the command catalog by scripts/gen-coverage.mjs; run `pnpm coverage:gen`) -->
The **ZPL** panel accepts every ZPL II command. A command that ZPLab does not recognise stays in the source and exports as written. [Working with ZPL](#working-with-zpl) lists when it is dropped. ZPLab recognises 132 of the 225 commands in every build. On desktop and server, ZPLab also recognises 15 more that need a connected printer. Another 57 are planned. See per-command coverage: [docs/zpl-coverage.md](docs/zpl-coverage.md).
<!-- coverage:end -->

## Limitations

- The GS1 builders skip the multi-part identifiers GDTI (253), GCN (255), GRAI (8003) and ITIP (8006), as barcode data and as Digital Link keys.

## Self-hosting

Extract the web release zip and serve its contents from your web server's root, not a subdirectory, or run the container:

```sh
docker run -p 8080:8080 ghcr.io/u8array/zplab:latest
```

Then open `http://localhost:8080`. The image is published with each release from v0.7.0. To build it yourself:

```sh
docker build -t zplab .
```

- The container serves static files only. Printing and previews run in the browser.
- Outbound calls go to `api.labelary.com` for previews and to the printer or Zebra Browser Print agent a user configures.
- `VITE_THIRD_PARTY_LABELARY=false` switches Labelary previews off for every user of that build. `VITE_LABELARY_API_URL` only sets the default endpoint, which a user can still change in Settings.
- Both are read at build time. Rebuild the image to change them, see the [build options](docs/development.md#build-options).
- A premium Labelary key entered in the web app is stored in that browser.

### REST server

An optional server exposes the draft, validate, patch, export and import logic to scripts and integrations, behind a bearer token. It also sends ZPL to the printers from `ZPLAB_PRINTERS` and reads their replies. Download the archive for your platform from the release assets. Set `ZPLAB_TOKEN` in your shell. Then start the binary or run the image:

```sh
docker run -p 127.0.0.1:8787:8787 -e ZPLAB_TOKEN ghcr.io/u8array/zplab-server:latest
```

The image also serves the designer at `http://localhost:8787`. That designer prints through the server and reads the printer's reply. Choose **ZPL printer (server)** under **File → Settings… → App → Printer** and enter the token there.

Routes and variables are in [packages/server/README.md](packages/server/README.md). [docker/compose.example.yml](docker/compose.example.yml) starts the static designer on port 8080 and the server on port 8787 together. The server has no storage.

## Development

```sh
pnpm install
pnpm dev
pnpm build   # output goes to dist/
```

Requires Node.js ≥ 24 and pnpm. The desktop app prints over raw TCP or the system spooler, and over USB on Linux and macOS. Stack, architecture and build options: [docs/development.md](docs/development.md).

## Contributing

Issues and pull requests are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT, see [LICENSE](LICENSE). The app sends no data to the developer, see [PRIVACY.md](PRIVACY.md).
