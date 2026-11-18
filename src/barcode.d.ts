export interface BarcodeOptions {
  msg: string;
  height?: number;
  moduleWidth?: number;
  fg?: string;
  bg?: string;
}

export function Barcode(options: BarcodeOptions): SVGElement | null;
