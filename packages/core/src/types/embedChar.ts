// ^ and ~ are reserved ZPL prefixes.
export const PAGE_EMBED_CHARS = ["#", "@", "|", "%", "&", "?", "!"] as const;
// The ZD230 embeds nothing with a lower case letter or a space. Digits and the comma belong to the embed, and _ \ - < > to the escapes of ^FH, ^FB, ^TB and ^BC.
export const FIELD_EMBED_CHARS = [...PAGE_EMBED_CHARS, "$", "*", "+", "=", "{", "[", "(", ")", "]", "}", ":", ";", "/", ".", "'", '"', "`"] as const;

// The ZD230 swaps an embed in ahead of every escape but the hex of ^FH, where the writer spells the _ of an embed in hex.
const KEPT_EMBED_CHARS: ReadonlySet<string> = new Set([...FIELD_EMBED_CHARS, "\\", "-", "<", ">", "_"]);

/** Whether the writer can arm ^FE again with the character a source field used. */
export function keepableEmbedChar(c: string): boolean {
  return KEPT_EMBED_CHARS.has(c);
}

/** Whether `c` can be the ^FE character of a source field. */
export function sourceEmbedChar(c: string): boolean {
  return c.length === 1 && c !== "^" && c !== "~";
}
