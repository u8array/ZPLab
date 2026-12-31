import { createBarcode1DPanel } from './barcode1d.panel';
import { ITF14_LABEL } from './palettePresets';
import { isItf14, type Interleaved2of5Props } from '@zplab/core/registry/interleaved2of5';
import { CheckboxRow } from '../components/Properties/CheckboxRow';
import { Itf14InlineStatus } from '../components/Properties/Itf14InlineStatus';

export const interleaved2of5Panel = createBarcode1DPanel<Interleaved2of5Props>({
  zplCommand: '^B2',
  locale: (t) => t.registry.interleaved2of5,
  hasCheckDigit: true,
  hriAboveConfigurable: true,
  valueStatus: (p, value) => isItf14(p) && <Itf14InlineStatus content={value} printerAddsCheck={p.checkDigit} />,
  // A GTIN identifies an article, and a counter would change it.
  counterless: isItf14,
  settingsRows: ({ obj, onChange }) => !obj.props.serial && (
    <CheckboxRow checked={isItf14(obj.props)} onChange={(itf14) => onChange({ itf14 })} label={ITF14_LABEL} />
  ),
});
