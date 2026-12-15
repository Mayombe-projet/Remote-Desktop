import type { BureauBridge } from '../../preload/api';

declare global {
  interface Window {
    bureau: BureauBridge;
  }
}
