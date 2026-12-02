import { describe, it, expect } from 'vitest';
import {
  normalizeHeaderForMatch,
  suggestColumnMapping,
  uniqueVariableName,
  nextFreeFnNumber,
  isMappingCompatibleWith,
  dbExcelParseOptions,
  isValidVariableName,
  isValidVariablePrompt,
  isWritableSlot,
  rowSlotOf,
  slotOnLabel,
  PROMPT_MAX_LENGTH,
  type ColumnMapping,
  type Variable,
} from '@zplab/core/types/Variable';

function mapping(
  headerSnapshot: string[],
  parseOptions?: ColumnMapping['parseOptions'],
): ColumnMapping {
  return { bindings: {}, headerSnapshot, ...(parseOptions ? { parseOptions } : {}) };
}

function v(name: string, id = name): Variable {
  return { id, name, fnNumber: 1, defaultValue: '' };
}

describe('normalizeHeaderForMatch', () => {
  it('lowercases and collapses spaces, dashes, underscores', () => {
    expect(normalizeHeaderForMatch('Product Code')).toBe('productcode');
    expect(normalizeHeaderForMatch('product_code')).toBe('productcode');
    expect(normalizeHeaderForMatch('Product-Code')).toBe('productcode');
    expect(normalizeHeaderForMatch('PRODUCT  CODE')).toBe('productcode');
  });

  it('leaves digits and other punctuation untouched', () => {
    expect(normalizeHeaderForMatch('SKU#1')).toBe('sku#1');
  });
});

describe('suggestColumnMapping', () => {
  it('matches variables to headers case- and whitespace-insensitively', () => {
    const variables = [v('sku'), v('productCode'), v('customer')];
    const headers = ['SKU', 'Product Code', 'Customer Name'];
    const result = suggestColumnMapping(variables, headers);
    expect(result).toEqual({
      sku: 'SKU',
      productCode: 'Product Code',
    });
    // 'customer' has no exact normalised match to 'Customer Name'.
    expect(result.customer).toBeUndefined();
  });

  it('consumes each header at most once (ties go to the first variable)', () => {
    const variables = [v('a', 'idA'), v('A', 'idA2')];
    const headers = ['a'];
    const result = suggestColumnMapping(variables, headers);
    expect(result).toEqual({ idA: 'a' });
  });

  it('returns empty object when nothing matches', () => {
    const variables = [v('sku')];
    const headers = ['totally-unrelated'];
    expect(suggestColumnMapping(variables, headers)).toEqual({});
  });

  it('returns empty object when no variables exist', () => {
    expect(suggestColumnMapping([], ['a', 'b'])).toEqual({});
  });
});

describe('uniqueVariableName + nextFreeFnNumber', () => {
  it('uniqueVariableName appends _2, _3 on collision', () => {
    const existing = [v('sku'), v('sku_2', 'x')];
    expect(uniqueVariableName('sku', existing)).toBe('sku_3');
  });

  it('nextFreeFnNumber returns 1 on empty set', () => {
    expect(nextFreeFnNumber([])).toBe(1);
  });

  it('nextFreeFnNumber skips taken slots', () => {
    expect(nextFreeFnNumber([1, 2, 4])).toBe(3);
  });

  it('nextFreeFnNumber returns null when 1-99 are all taken', () => {
    const all = Array.from({ length: 99 }, (_, i) => i + 1);
    expect(nextFreeFnNumber(all)).toBeNull();
  });
});

describe('isMappingCompatibleWith', () => {
  it('header-row: same names in same order → compatible', () => {
    expect(isMappingCompatibleWith(mapping(['sku', 'qty']), ['sku', 'qty'])).toBe(true);
  });

  it('header-row: same names reordered → compatible', () => {
    expect(isMappingCompatibleWith(mapping(['sku', 'qty']), ['qty', 'sku'])).toBe(true);
  });

  it('header-row: different name set → incompatible', () => {
    expect(isMappingCompatibleWith(mapping(['sku', 'qty']), ['sku', 'price'])).toBe(false);
  });

  it('header-row: subset (one column dropped) → incompatible', () => {
    expect(isMappingCompatibleWith(mapping(['sku', 'qty']), ['sku'])).toBe(false);
  });

  it('header-row: superset (extra column) → incompatible', () => {
    expect(isMappingCompatibleWith(mapping(['sku', 'qty']), ['sku', 'qty', 'note'])).toBe(false);
  });

  it('headerless: same column count → compatible regardless of names', () => {
    expect(
      isMappingCompatibleWith(
        mapping(['Column 1', 'Column 2', 'Column 3'], { hasHeaderRow: false }),
        ['Column 1', 'Column 2', 'Column 3'],
      ),
    ).toBe(true);
  });

  it('headerless: different column count → incompatible', () => {
    expect(
      isMappingCompatibleWith(
        mapping(['Column 1', 'Column 2'], { hasHeaderRow: false }),
        ['Column 1', 'Column 2', 'Column 3'],
      ),
    ).toBe(false);
  });
});

describe('isValidVariableName', () => {
  it('accepts ordinary marker-safe names', () => {
    for (const n of ['sku', 'order_id', 'My Var', 'price-1']) {
      expect(isValidVariableName(n)).toBe(true);
    }
  });

  it('rejects empty / marker-delimiter / newline names', () => {
    for (const n of ['', '   ', 'a«b', 'a»b', 'a\nb']) {
      expect(isValidVariableName(n)).toBe(false);
    }
  });

  it('rejects reserved clock bodies (editor would render them as clock chips)', () => {
    for (const n of ['clock:Y', 'clock2:m', 'clock3:S']) {
      expect(isValidVariableName(n)).toBe(false);
    }
  });

  it('accepts clock-like names that are not exact single-letter clock tokens', () => {
    // Only `clock([23]?):<one letter>` is special-cased by the classifiers; these
    // longer/different shapes never resolve as clock markers.
    for (const n of ['clock:Year', 'clock:', 'clock2:month', 'clockX:Y', 'clock4:Y']) {
      expect(isValidVariableName(n)).toBe(true);
    }
  });
});

describe('dbExcelParseOptions', () => {
  it('drops hasHeaderRow so a later CSV import cannot read as compatible-by-count', () => {
    expect(dbExcelParseOptions({ hasHeaderRow: false, delimiter: ';' })).toEqual({ delimiter: ';' });
  });

  it('returns undefined when nothing but hasHeaderRow was set', () => {
    expect(dbExcelParseOptions({ hasHeaderRow: false })).toBeUndefined();
  });

  it('passes undefined through', () => {
    expect(dbExcelParseOptions(undefined)).toBeUndefined();
  });
});

describe('isValidVariablePrompt', () => {
  it('accepts letters, the digits 1 to 9 and spaces, up to the ^FN limit', () => {
    for (const prompt of ['Lot number', 'Weight 19 kg', 'a'.repeat(PROMPT_MAX_LENGTH)]) {
      expect(isValidVariablePrompt(prompt), prompt).toBe(true);
    }
  });

  it('refuses what the ^FN parameter cannot carry', () => {
    const lineBreak = `a${String.fromCharCode(10)}b`;
    for (const prompt of ['', '   ', 'Weight 0 kg', 'Lot, number', 'Größe', 'say "x"', 'a^b', 'a~b', lineBreak, 'a'.repeat(PROMPT_MAX_LENGTH + 1)]) {
      expect(isValidVariablePrompt(prompt), prompt).toBe(false);
    }
  });
});

describe("the slots of a row of labels", () => {
  it("reads the label and the design's slot off a slot of a row, and back", () => {
    expect(rowSlotOf(101)).toEqual({ fnNumber: 1, labelIndex: 1 });
    expect(rowSlotOf(1999)).toEqual({ fnNumber: 99, labelIndex: 19 });
    expect(slotOnLabel(99, 19)).toBe(1999);
    expect(slotOnLabel(7, 0)).toBe(7);
  });

  it("reads no label off a slot of the design or one past the last label", () => {
    expect(rowSlotOf(99)).toBeNull();
    expect(rowSlotOf(100)).toBeNull();
    expect(rowSlotOf(2001)).toBeNull();
  });

  it("writes a slot of the design or of a row, but not 100", () => {
    expect(isWritableSlot(100)).toBe(false);
    expect(isWritableSlot(101)).toBe(true);
    expect(isWritableSlot(1)).toBe(true);
  });
});
