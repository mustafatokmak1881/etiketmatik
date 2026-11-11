declare module "./qrcode.js" {
  interface QRCodeOptions {
    msg: string;
    dim?: number;
    pad?: number;
    mtx?: number;
    ecl?: "L" | "M" | "Q" | "H";
    ecb?: number;
    pal?: [string, string];
    vrb?: number;
  }
  export function QRCode(options: QRCodeOptions): SVGElement;
}
