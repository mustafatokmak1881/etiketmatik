/**
 * Minimal Code 128B barcode generator (SVG).
 * Offline, no dependencies. Suitable for product barcodes on thermal labels.
 */
'use strict';

const CODE128_PATTERNS = [
  "11011001100","11001101100","11001100110","10010011000","10010001100",
  "10001001100","10011001000","10011000100","10001100100","11001001000",
  "11001000100","11000100100","10110011100","10011011100","10011001110",
  "10111001100","10011101100","10011100110","11001110010","11001011100",
  "11001001110","11011100100","11001110100","11101101110","11101001100",
  "11100101100","11100100110","11101100100","11100110100","11100110010",
  "11011011000","11011000110","11000110110","10100011000","10001011000",
  "10001000110","10110001000","10001101000","10001100010","11010001000",
  "11000101000","11000100010","10110111000","10110001110","10001101110",
  "10111011000","10111000110","10001110110","11101110110","11010001110",
  "11000101110","11011101000","11011100010","11011101110","11101011000",
  "11101000110","11100010110","11101101000","11101100010","11100011010",
  "11101111010","11001000010","11110001010","10100110000","10100001100",
  "10010110000","10010000110","10000101100","10000100110","10110010000",
  "10110000100","10011010000","10011000010","10000110100","10000110010",
  "11000010010","11001010000","11110111010","11000010100","10001111010",
  "10100111100","10010111100","10010011110","10111100100","10011110100",
  "10011110010","11110100100","11110010100","11110010010","11011011110",
  "11011110110","11110110110","10101111000","10100011110","10001011110",
  "10111101000","10111100010","11110101000","11110100010","10111011110",
  "10111101110","11101011110","11110101110","11010000100","11010010000",
  "11010011100","1100011101011" // STOP
];

// Code Set B start = 104
const START_B = 104;
const STOP = 106;

function encodeCode128B(text) {
  const clean = String(text).replace(/[^\x20-\x7E]/g, "?");
  if (!clean) return null;

  let checksum = START_B;
  const codes = [START_B];

  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i) - 32;
    if (code < 0 || code > 95) continue;
    codes.push(code);
    checksum += code * (i + 1);
  }

  codes.push(checksum % 103);
  codes.push(STOP);

  return codes;
}

/**
 * Create an SVG element for a Code 128 barcode.
 * @param {object} opts
 * @param {string} opts.msg - barcode value
 * @param {number} [opts.height=40] - bar height in px
 * @param {number} [opts.moduleWidth=1.4] - single module width
 * @param {string} [opts.fg="#000000"]
 * @param {string} [opts.bg="#ffffff"]
 * @returns {SVGElement|null}
 */
function Barcode(opts) {
  const msg = (opts && opts.msg) ? String(opts.msg).trim() : "";
  if (!msg) return null;

  const height = opts.height || 40;
  const moduleWidth = opts.moduleWidth || 1.4;
  const fg = opts.fg || "#000000";
  const bg = opts.bg || "#ffffff";

  const codes = encodeCode128B(msg);
  if (!codes) return null;

  let path = "";
  let x = 0;
  // quiet zone
  const quiet = 10 * moduleWidth;
  x += quiet;

  for (const c of codes) {
    const pattern = CODE128_PATTERNS[c];
    if (!pattern) continue;
    for (let i = 0; i < pattern.length; i++) {
      if (pattern[i] === "1") {
        path += `M${x.toFixed(2)},0 h${moduleWidth} v${height} h-${moduleWidth} Z `;
      }
      x += moduleWidth;
    }
  }
  x += quiet;

  const width = x;
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("xmlns", svgNS);
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", String(Math.round(width)));
  svg.setAttribute("height", String(height));
  svg.setAttribute("shape-rendering", "crispEdges");

  const bgRect = document.createElementNS(svgNS, "rect");
  bgRect.setAttribute("x", "0");
  bgRect.setAttribute("y", "0");
  bgRect.setAttribute("width", String(width));
  bgRect.setAttribute("height", String(height));
  bgRect.setAttribute("fill", bg);
  svg.appendChild(bgRect);

  const barPath = document.createElementNS(svgNS, "path");
  barPath.setAttribute("d", path);
  barPath.setAttribute("fill", fg);
  svg.appendChild(barPath);

  return svg;
}

export { Barcode };
