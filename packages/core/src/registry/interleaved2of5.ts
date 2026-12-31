import type { PropSpecs } from '../types/propSpec';
import { BARCODE_1D_PROP_SPECS, createBarcode1DCore, type Barcode1DCoreConfig, type Barcode1DProps } from './barcode1d';
import { itf14CheckFindings } from '../lib/itf14';
import { formatInterleaved2of5Hri } from './hriFormatters';

export interface Interleaved2of5Props extends Barcode1DProps {
  /** The field holds a GTIN-14. The mode adds its rules and does not change the emit. */
  itf14?: boolean;
}

export const isItf14 = (props: Interleaved2of5Props): boolean => props.itf14 === true;

export const INTERLEAVED2OF5_PROP_SPECS: PropSpecs<Interleaved2of5Props> = {
  ...BARCODE_1D_PROP_SPECS,
  itf14: { type: 'boolean' },
};

export const interleaved2of5CoreConfig: Barcode1DCoreConfig<Interleaved2of5Props> = {
  label: 'Interleaved 2 of 5',
  icon: 'I25',
  placeholderContent: '12345678',
  group: 'code-1d',
  propSpecs: INTERLEAVED2OF5_PROP_SPECS,
  hri: { formatHri: formatInterleaved2of5Hri },
  valuePreflight: ({ props }) => (isItf14(props) ? itf14CheckFindings(props.content, props.checkDigit) : []),
  // GS1 General Specifications 5.3.2.2.
  quietZoneModules: (p) => (isItf14(p) ? 10 : undefined),
  zplCommand: (p) => {
    const interp = p.printInterpretation ? 'Y' : 'N';
    const check = p.checkDigit ? 'Y' : 'N';
    return `^B2${p.rotation},${p.height},${interp},${p.printInterpretationAbove ? 'Y' : 'N'},${check}`;
  },
  contentSpec: { charset: '0-9' },
};

export const interleaved2of5 = createBarcode1DCore(interleaved2of5CoreConfig);
