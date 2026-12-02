// Annotation model for step screenshots. All geometry is normalized 0..1
// relative to the ORIGINAL image so crops/zoom/re-renders stay stable.

export type AnnotationType =
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'highlight'
  | 'text'
  | 'pen'
  | 'callout'
  | 'blur'
  | 'redact';

export type AnnotationColor = 'red' | 'cobalt' | 'amber' | 'green' | 'ink';

export const ANNOTATION_COLORS: Record<AnnotationColor, string> = {
  red: '#C8372D', // red-pencil (default)
  cobalt: '#2D5DA6',
  amber: '#B7791F',
  green: '#2F7D4F',
  ink: '#1F2328',
};

export interface Annotation {
  id: string;
  type: AnnotationType;
  color: AnnotationColor;
  /** stroke width as a fraction of image width (~0.002-0.01) */
  strokeWidth?: number;
  // normalized geometry (meaning depends on type)
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  /** endpoint for arrows */
  x2?: number;
  y2?: number;
  /** polyline for pen: flat [x,y,x,y,...] normalized */
  points?: number[];
  text?: string;
  /** callout number */
  number?: number;
  /** font size as fraction of image height */
  fontSize?: number;
}

/** Manual crop rect, normalized 0..1 of the original image. Overrides auto-zoom. */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function parseAnnotations(json: string | null | undefined): Annotation[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v as Annotation[]) : [];
  } catch {
    return [];
  }
}

export function parseCrop(json: string | null | undefined): CropRect | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as CropRect;
    return v && v.w > 0 && v.h > 0 ? v : null;
  } catch {
    return null;
  }
}

/** True when the annotations include privacy-sensitive regions (blur/redact)
 *  that must be baked into a flattened variant. */
export function hasPrivacyAnnotation(annotations: Annotation[]): boolean {
  return annotations.some((a) => a.type === 'blur' || a.type === 'redact');
}
