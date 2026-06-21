export interface Point {
  x: number;
  y: number;
}

export interface Segment {
  p1: Point;
  p2: Point;
}

export interface CotaMatch {
  id: string;
  text: string;
  value: number;
  point: Point;           // Coordinates of text in canvas coordinate space
  lineStart: Point;       // Start of nearest cota line segment
  lineEnd: Point;         // End of nearest cota line segment
  pixelLength: number;    // Length of the vector line
  scale: number;          // Calculated scale (pixels / meter)
  confidence: number;     // Match confidence (0 - 100%)
}

export interface SavedArea {
  id: string;
  name: string;
  estimatedArea: number;   // In square meters (m²)
  pointsTotal: number;
  pointsInside: number;
  boundingBox: {
    xMin: number;
    yMin: number;
    xMax: number;
    yMax: number;
  };
  color: string;
  maskData: Uint8ClampedArray; // Binary occupancy mask of the room (0 or 255)
  maskWidth: number;
  maskHeight: number;
  maskX: number;              // Offset on main canvas
  maskY: number;              // Offset on main canvas
}

export type ToolMode = 'NAVIGATE' | 'CALIBRATE' | 'SELECT_ROOM' | 'RULER';

export interface LogEntry {
  id: string;
  timestamp: string;
  type: 'info' | 'success' | 'warn' | 'error';
  message: string;
}
