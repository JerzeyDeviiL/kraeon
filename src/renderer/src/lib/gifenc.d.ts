declare module 'gifenc' {
  export interface WriteFrameOpts {
    palette?: number[][];
    delay?: number;
    transparent?: boolean;
    transparentIndex?: number;
    repeat?: number;
  }
  export interface GIFEncoderInstance {
    writeFrame: (index: Uint8Array, width: number, height: number, opts?: WriteFrameOpts) => void;
    finish: () => void;
    bytes: () => Uint8Array;
  }
  export function GIFEncoder(): GIFEncoderInstance;
  export function quantize(rgba: Uint8Array | Uint8ClampedArray, maxColors: number): number[][];
  export function applyPalette(rgba: Uint8Array | Uint8ClampedArray, palette: number[][]): Uint8Array;
}
