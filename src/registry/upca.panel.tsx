import { createBarcode1DPanel } from './barcode1d.panel';
import { EanInlineStatus } from '../components/Properties/EanInlineStatus';

export const upcaPanel = createBarcode1DPanel({
  zplCommand: '^BU',
  locale: (t) => t.registry.upca,
  hasCheckDigit: false,
  hriAboveConfigurable: true,
  valueStatus: (_props, value) => <EanInlineStatus type="upca" content={value} />,
});
