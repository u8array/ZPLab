import { createBarcode1DPanel } from './barcode1d.panel';
import { EanInlineStatus } from '../components/Properties/EanInlineStatus';

export const upcePanel = createBarcode1DPanel({
  zplCommand: '^B9',
  locale: (t) => t.registry.upce,
  hasCheckDigit: false,
  hriAboveConfigurable: true,
  valueStatus: (_props, value) => <EanInlineStatus type="upce" content={value} />,
});
