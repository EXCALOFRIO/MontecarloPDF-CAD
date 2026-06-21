import { Point, Segment } from './types';

// Computes Euclidean distance between two points
export function euclideanDistance(p1: Point, p2: Point): number {
  return Math.sqrt((p1.x - p2.x) ** 2 + (p1.y - p2.y) ** 2);
}

// Snapping: Checks if cursor is near any vector endpoint
export function findNearestVectorEndpoint(
  p: Point,
  segments: Segment[],
  thresholdPixels: number = 15
): Point | null {
  let nearest: Point | null = null;
  let minDist = thresholdPixels;

  for (const seg of segments) {
    const dist1 = euclideanDistance(p, seg.p1);
    if (dist1 < minDist) {
      minDist = dist1;
      nearest = seg.p1;
    }

    const dist2 = euclideanDistance(p, seg.p2);
    if (dist2 < minDist) {
      minDist = dist2;
      nearest = seg.p2;
    }
  }

  return nearest;
}

// Snapping: Search for the centroid of the darkest pixel cluster in a local region (walls/lines)
export function findCentroidSnapping(
  ix: number,
  iy: number,
  width: number,
  height: number,
  imgData: Uint8ClampedArray,
  radius: number = 10
): Point | null {
  const startX = Math.max(0, Math.floor(ix - radius));
  const endX = Math.min(width - 1, Math.floor(ix + radius));
  const startY = Math.max(0, Math.floor(iy - radius));
  const endY = Math.min(height - 1, Math.floor(iy + radius));

  let sumX = 0;
  let sumY = 0;
  let count = 0;
  let darkestVal = 255;
  let darkestX = -1;
  let darkestY = -1;

  // First pass: locate the single absolute darkest pixel in the search area
  for (let y = startY; y <= endY; y++) {
    for (let x = startX; x <= endX; x++) {
      const idx = (y * width + x) * 4;
      const r = imgData[idx];
      const g = imgData[idx + 1];
      const b = imgData[idx + 2];
      const val = (r + g + b) / 3;

      if (val < darkestVal) {
        darkestVal = val;
        darkestX = x;
        darkestY = y;
      }
    }
  }

  // If the darkest pixel is reasonably dark (less than 130 represent wall / lines)
  if (darkestVal < 130 && darkestX !== -1) {
    // Perform local centroid around the dark point to find the center of the cota or wall line
    const localRad = 4;
    const lX1 = Math.max(0, darkestX - localRad);
    const lX2 = Math.min(width - 1, darkestX + localRad);
    const lY1 = Math.max(0, darkestY - localRad);
    const lY2 = Math.min(height - 1, darkestY + localRad);

    for (let y = lY1; y <= lY2; y++) {
      for (let x = lX1; x <= lX2; x++) {
        const idx = (y * width + x) * 4;
        const r = imgData[idx];
        const g = imgData[idx + 1];
        const b = imgData[idx + 2];
        const val = (r + g + b) / 3;

        // Weight pixels that are dark
        if (val < 130) {
          const weight = 255 - val;
          sumX += x * weight;
          sumY += y * weight;
          count += weight;
        }
      }
    }

    if (count > 0) {
      return { x: sumX / count, y: sumY / count };
    }
  }

  return null;
}

// Queue-based, highly fast and non-recursive Flood Fill algorithm
// to prevent Stack Overflow on large images, with built-in leakage cap
export function queueBasedFloodFill(
  startX: number,
  startY: number,
  width: number,
  height: number,
  imgData: Uint8ClampedArray,
  tolerance: number = 30
): {
  mask: Uint8ClampedArray;
  boundingBox: { xMin: number; yMin: number; xMax: number; yMax: number };
  fillCount: number;
} | null {
  // Validate boundaries
  if (startX < 0 || startX >= width || startY < 0 || startY >= height) {
    return null;
  }

  let currentY = startY;
  let currentX = startX;
  const sOffset = (currentY * width + currentX) * 4;
  const sr = imgData[sOffset];
  const sg = imgData[sOffset + 1];
  const sb = imgData[sOffset + 2];
  let sLum = (sr + sg + sb) / 3;

  // Let's refine the threshold criteria: floorplan rooms are always light pixels.
  // Clicking on a wall (dark pixel) should return an error or null unless we correct it.
  if (sLum < 165) {
    let bestX = currentX;
    let bestY = currentY;
    let maxLum = sLum;
    const r = 10;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const nx = currentX + dx;
        const ny = currentY + dy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          const off = (ny * width + nx) * 4;
          const lum = (imgData[off] + imgData[off + 1] + imgData[off + 2]) / 3;
          if (lum > maxLum) {
            maxLum = lum;
            bestX = nx;
            bestY = ny;
          }
        }
      }
    }
    if (maxLum >= 140) {
      currentX = bestX;
      currentY = bestY;
      sLum = maxLum;
    } else {
      return null;
    }
  }

  const mask = new Uint8ClampedArray(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  // Push starter node
  const startIdx = currentY * width + currentX;
  queue[tail++] = startIdx;
  mask[startIdx] = 255; // 255 represents marked inside

  let xMin = currentX;
  let xMax = currentX;
  let yMin = currentY;
  let yMax = currentY;
  
  let fillCount = 0;
  const maxPixelsCap = 350000; // Limit to 350k pixels (huge room!) to prevent leakage in unclosed plans

  // Threshold of floor luminosity (below this average RGB we assume it's a solid line wall limit)
  const floorThreshold = 255 - (tolerance * 2.2);

  while (head < tail) {
    if (fillCount > maxPixelsCap) {
      break; // Abort further flood to avoid freezing the system on leaked templates
    }

    const currIdx = queue[head++];
    const cx = currIdx % width;
    const cy = Math.floor(currIdx / width);

    // Update bounding box
    if (cx < xMin) xMin = cx;
    if (cx > xMax) xMax = cx;
    if (cy < yMin) yMin = cy;
    if (cy > yMax) yMax = cy;

    fillCount++;

    // Neighbors: Right, Left, Down, Up
    const neighbors = [
      { x: cx + 1, y: cy },
      { x: cx - 1, y: cy },
      { x: cx, y: cy + 1 },
      { x: cx, y: cy - 1 },
    ];

    for (const nb of neighbors) {
      if (nb.x >= 0 && nb.x < width && nb.y >= 0 && nb.y < height) {
        const nidx = nb.y * width + nb.x;

        if (mask[nidx] === 0) {
          const pxOffset = nidx * 4;
          const r = imgData[pxOffset];
          const g = imgData[pxOffset + 1];
          const b = imgData[pxOffset + 2];
          const lum = (r + g + b) / 3;

          // Check if this pixel is clear/ground (greater than our dynamic threshold)
          if (lum >= floorThreshold) {
            mask[nidx] = 255;
            queue[tail++] = nidx;
          }
        }
      }
    }
  }

  return {
    mask,
    boundingBox: { xMin, yMin, xMax, yMax },
    fillCount,
  };
}
