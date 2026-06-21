import { useState, useEffect, useRef, useCallback, MouseEvent, WheelEvent } from 'react';
import { 
  FileUp, 
  Settings, 
  MapPin, 
  MousePointer, 
  Ruler as RulerIcon, 
  Play, 
  Pause, 
  RotateCcw, 
  Save, 
  Check, 
  Trash2, 
  Plus, 
  Eye, 
  HelpCircle, 
  Sliders, 
  BarChart4, 
  Zap, 
  Search, 
  Target, 
  Maximize, 
  Square,
  Activity,
  Award,
  ChevronRight,
  Info,
  Layers,
  AlertTriangle,
  Compass,
  FileText,
  X,
  Upload
} from "lucide-react";

import { Point, Segment, CotaMatch, SavedArea, ToolMode, LogEntry } from './types';
import { euclideanDistance, findNearestVectorEndpoint, findCentroidSnapping, queueBasedFloodFill } from './algorithms';

// One loaded blueprint (PDF/image). Heavy pixel/vector data lives in docDataRef; this holds the per-document working state.
interface DocMeta {
  id: string;
  fileName: string;
  scale: number;
  isScaleConfigured: boolean;
  savedAreas: SavedArea[];
  cotaCandidates: CotaMatch[];
  pan: { x: number; y: number };
  zoom: number;
}
interface DocData {
  offscreen: HTMLCanvasElement;
  imgData: Uint8ClampedArray;
  segments: Segment[];
  texts: any[];
}

export default function App() {
  // --- LIBRARY LOADING ---
  const [libsReady, setLibsReady] = useState({ pdfjs: false, tesseract: false });
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStatus, setProcessingStatus] = useState('');
  const [ocrProgress, setOcrProgress] = useState(0);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);

  // --- core PERSISTENT STATE ---
  const [scale, setScale] = useState<number>(80.0); // pixels = 1 meter default (will require calibration)
  const [isScaleConfigured, setIsScaleConfigured] = useState<boolean>(false); // Scale pending calibration at start!
  const [activeMode, setActiveMode] = useState<ToolMode>('CALIBRATE'); // Force calibration mode at start
  const [selectionMethod, setSelectionMethod] = useState<'AUTO' | 'MANUAL'>('MANUAL'); // Always manual selection
  const [selectionFusionMode, setSelectionFusionMode] = useState<'REPLACE' | 'ADD' | 'SUBTRACT'>('REPLACE');
  const [polygonPoints, setPolygonPoints] = useState<Point[]>([]);
  const [isCtrlPressed, setIsCtrlPressed] = useState<boolean>(false);
  const [isShiftPressed, setIsShiftPressed] = useState<boolean>(false);
  const [tolerance, setTolerance] = useState<number>(30); // Color floodfill tolerance
  const [isSnappingEnabled, setIsSnappingEnabled] = useState<boolean>(true);
  const savedAreaCanvasesRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  
  // --- MULTI-DOCUMENT MANAGER ---
  const [docs, setDocs] = useState<DocMeta[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const docDataRef = useRef<Map<string, DocData>>(new Map());

  // --- BLUEPRINT DATA (working state = active document) ---
  const [fileName, setFileName] = useState<string>('');
  const [cotaCandidates, setCotaCandidates] = useState<CotaMatch[]>([]);
  const [savedAreas, setSavedAreas] = useState<SavedArea[]>([]);
  const [activeAreaColors, setActiveAreaColors] = useState<string[]>([
    'rgba(16, 185, 129, 0.25)', // emerald
    'rgba(14, 165, 233, 0.25)', // sky
    'rgba(168, 85, 247, 0.25)', // purple
    'rgba(245, 158, 11, 0.25)', // amber
    'rgba(236, 72, 153, 0.25)', // pink
    'rgba(99, 102, 241, 0.25)',  // indigo
  ]);

  // --- INTERACTIVE & DRAG TOOLS ---
  const [zoom, setZoom] = useState<number>(0.75);
  const [panX, setPanX] = useState<number>(80);
  const [panY, setPanY] = useState<number>(40);
  const [calibPoints, setCalibPoints] = useState<Point[]>([]);
  const [showVectors, setShowVectors] = useState<boolean>(false);
  const [hoveredSavedAreaId, setHoveredSavedAreaId] = useState<string | null>(null);

  // --- MONTE CARLO SIMULATION STATE ---
  const [simPointsTotal, setSimPointsTotal] = useState<number>(0);
  const [simPointsInside, setSimPointsInside] = useState<number>(0);
  const [simEstimatedArea, setSimEstimatedArea] = useState<number>(0);
  const [isSimulating, setIsSimulating] = useState<boolean>(false);
  const [simCompleted, setSimCompleted] = useState<boolean>(false);
  const [simRate, setSimRate] = useState<number>(800); // points shot per frame (higher = faster convergence)
  const SIM_TARGET_POINTS = 150000; // convergence target: more points = higher precision
  const [customRoomName, setCustomRoomName] = useState<string>('Salón Principal');

  // --- LOG UTILITY ---
  const [logs, setLogs] = useState<LogEntry[]>([
    { id: '1', timestamp: new Date().toLocaleTimeString(), type: 'info', message: 'Iniciando Planímetro Inteligente Montecarlo...' },
    { id: '2', timestamp: new Date().toLocaleTimeString(), type: 'warn', message: '¡ESCALA NO CALIBRADA! Por favor, marque una línea de distancia conocida en el plano para calibrar.' },
    { id: '3', timestamp: new Date().toLocaleTimeString(), type: 'info', message: 'Snapping inteligente acoplado. Imán activo.' }
  ]);

  // --- CANVAS REFS ---
  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const simPointsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeRoomMaskCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // --- GEOMETRIC CACHES (Refs) ---
  const parsedSegmentsRef = useRef<Segment[]>([]);
  const parsedTextsRef = useRef<any[]>([]);
  const blueprintImgDataRef = useRef<Uint8ClampedArray | null>(null);
  
  // Flood fill current result
  const currentMaskDataRef = useRef<Uint8ClampedArray | null>(null);
  const currentMaskBBoxRef = useRef<{ xMin: number; yMin: number; xMax: number; yMax: number } | null>(null);

  // Simulation variables (running values stored in refs for blazingly fast 60FPS animation)
  const simPointsTotalRef = useRef<number>(0);
  const simPointsInsideRef = useRef<number>(0);

  // Interaction refs
  const dragStartRef = useRef<{ x: number, y: number } | null>(null);
  const isPanningRef = useRef<boolean>(false);
  const currentMouseEventRef = useRef<Point>({ x: 0, y: 0 });
  const snappedPointRef = useRef<Point | null>(null);

  // --- DYNAMIC DIALOGS ---
  const [showCalibDialog, setShowCalibDialog] = useState<boolean>(false);
  const [calibDistanceInput, setCalibDistanceInput] = useState<string>('3.00');

  // Add system logs
  const addLog = useCallback((type: 'info' | 'success' | 'warn' | 'error', message: string) => {
    console.log(`[${type.toUpperCase()}] ${message}`);
  }, []);

  // --- INITIALIZE & ATTACH STATIC Blueprint TEMPLATE ---
  useEffect(() => {
    // Helper to dynamically load a script if not present
    const loadScript = (url: string, id: string, onLoad: () => void) => {
      if (document.getElementById(id)) return;
      const script = document.createElement('script');
      script.id = id;
      script.src = url;
      script.crossOrigin = 'anonymous';
      script.referrerPolicy = 'no-referrer';
      script.onload = onLoad;
      document.body.appendChild(script);
    };

    // Check if CDN libs are available in the window
    const checkLibraries = () => {
      const pdfjsOk = !!(window as any).pdfjsLib;
      setLibsReady(prev => ({ ...prev, pdfjs: pdfjsOk }));

      if (pdfjsOk) {
        (window as any).pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js';
      } else {
        // Fallback dynamic script loading in case index.html load failed or was delayed
        loadScript(
          'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.min.js',
          'pdfjs-fallback-script',
          () => {
            if ((window as any).pdfjsLib) {
              (window as any).pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js';
              setLibsReady(prev => ({ ...prev, pdfjs: true }));
            }
          }
        );
      }
    };

    checkLibraries();
    const timer = setInterval(checkLibraries, 1000);

    return () => clearInterval(timer);
  }, []);

  // Track key events for quick CAD operation modifiers and escape to reset
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Control' || e.key === 'Meta') {
        setIsCtrlPressed(true);
      }
      if (e.key === 'Shift') {
        setIsShiftPressed(true);
      }
      if (e.key === 'Escape') {
        clearActiveSelection();
        setCalibPoints([]);
        setPolygonPoints([]);
      }
      if (e.key === 'Backspace' || (e.ctrlKey && e.key.toLowerCase() === 'z') || (e.metaKey && e.key.toLowerCase() === 'z')) {
        setPolygonPoints(p => {
          if (p.length > 0) {
            return p.slice(0, -1);
          }
          return p;
        });
        setCalibPoints(c => {
          if (c.length > 0) {
            return c.slice(0,-1);
          }
          return c;
        });
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Control' || e.key === 'Meta') {
        setIsCtrlPressed(false);
      }
      if (e.key === 'Shift') {
        setIsShiftPressed(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  // --- HIGH FIDELITY COORDINATE TRANSFORM ENGINE ---
  const screenToImage = useCallback((sx: number, sy: number): Point => {
    return {
      x: (sx - panX) / zoom,
      y: (sy - panY) / zoom
    };
  }, [panX, panY, zoom]);

  const imageToScreen = useCallback((ix: number, iy: number): Point => {
    return {
      x: ix * zoom + panX,
      y: iy * zoom + panY
    };
  }, [panX, panY, zoom]);

  // --- COMPUTE BOUNDING BOX FROM BINARY MASK DATA ---
  const computeBoundingBoxFromMask = (mask: Uint8ClampedArray, width: number, height: number) => {
    let xMin = width;
    let yMin = height;
    let xMax = 0;
    let yMax = 0;
    let hasPixels = false;
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] === 255) {
        hasPixels = true;
        const x = i % width;
        const y = Math.floor(i / width);
        if (x < xMin) xMin = x;
        if (x > xMax) xMax = x;
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;
      }
    }
    return hasPixels ? { xMin, yMin, xMax, yMax } : null;
  };

  // --- GENERATE MASK FROM MANUAL POLYGON DESIGN ---
  const generateMaskFromPolygon = useCallback((pts: Point[]) => {
    const offscreen = offscreenCanvasRef.current;
    if (!offscreen || pts.length < 3) return;

    addLog('info', `Previsualizando polígono manual de ${pts.length} puntos...`);

    // Calculate Bounding Box of the clicked vertices
    let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
    pts.forEach(p => {
      if (p.x < xMin) xMin = p.x;
      if (p.y < yMin) yMin = p.y;
      if (p.x > xMax) xMax = p.x;
      if (p.y > yMax) yMax = p.y;
    });

    const bbox = {
      xMin: Math.max(0, Math.floor(xMin)),
      yMin: Math.max(0, Math.floor(yMin)),
      xMax: Math.min(offscreen.width, Math.ceil(xMax)),
      yMax: Math.min(offscreen.height, Math.ceil(yMax))
    };

    // Render transparent emerald fill with glow on active room mask canvas
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = offscreen.width;
    maskCanvas.height = offscreen.height;
    const mCtx = maskCanvas.getContext('2d');
    if (mCtx) {
      mCtx.fillStyle = 'rgba(16, 185, 129, 0.15)';
      mCtx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
      mCtx.lineWidth = 3;
      mCtx.shadowColor = '#10b981';
      mCtx.shadowBlur = 6;
      
      mCtx.beginPath();
      mCtx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        mCtx.lineTo(pts[i].x, pts[i].y);
      }
      mCtx.closePath();
      mCtx.fill();
      mCtx.stroke();

      activeRoomMaskCanvasRef.current = maskCanvas;
    }

    setCustomRoomName('Habitación Manual');
  }, [addLog]);

  // --- MERGE MANUAL POLYGON INTO PASSIVE SELECTION ENGINE ---
  const applyManualPolygon = (fusionMode: 'REPLACE' | 'ADD' | 'SUBTRACT') => {
    const offscreen = offscreenCanvasRef.current;
    if (!offscreen || polygonPoints.length < 3) return;

    addLog('info', `Fusionando polígono de ${polygonPoints.length} puntos como ${fusionMode}...`);

    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = offscreen.width;
    tempCanvas.height = offscreen.height;
    const tempCtx = tempCanvas.getContext('2d');
    if (!tempCtx) return;

    tempCtx.fillStyle = '#ffffff';
    tempCtx.beginPath();
    tempCtx.moveTo(polygonPoints[0].x, polygonPoints[0].y);
    for (let i = 1; i < polygonPoints.length; i++) {
      tempCtx.lineTo(polygonPoints[i].x, polygonPoints[i].y);
    }
    tempCtx.closePath();
    tempCtx.fill();

    const tempImgData = tempCtx.getImageData(0, 0, tempCanvas.width, tempCanvas.height);
    const pixels = tempImgData.data;

    const polyMask = new Uint8ClampedArray(tempCanvas.width * tempCanvas.height);
    for (let i = 0; i < polyMask.length; i++) {
      polyMask[i] = pixels[i * 4] > 128 ? 255 : 0;
    }

    let finalMask: Uint8ClampedArray;
    let finalBBox: { xMin: number; yMin: number; xMax: number; yMax: number } | null;

    if (fusionMode === 'REPLACE' || !currentMaskDataRef.current) {
      finalMask = polyMask;
      let xMin = offscreen.width, yMin = offscreen.height, xMax = 0, yMax = 0;
      polygonPoints.forEach(p => {
        if (p.x < xMin) xMin = p.x;
        if (p.y < yMin) yMin = p.y;
        if (p.x > xMax) xMax = p.x;
        if (p.y > yMax) yMax = p.y;
      });
      finalBBox = {
        xMin: Math.max(0, Math.floor(xMin)),
        yMin: Math.max(0, Math.floor(yMin)),
        xMax: Math.min(offscreen.width, Math.ceil(xMax)),
        yMax: Math.min(offscreen.height, Math.ceil(yMax))
      };
    } else if (fusionMode === 'ADD') {
      finalMask = new Uint8ClampedArray(polyMask.length);
      const prev = currentMaskDataRef.current;
      for (let i = 0; i < finalMask.length; i++) {
        finalMask[i] = (prev[i] === 255 || polyMask[i] === 255) ? 255 : 0;
      }
      let xMin = offscreen.width, yMin = offscreen.height, xMax = 0, yMax = 0;
      polygonPoints.forEach(p => {
        if (p.x < xMin) xMin = p.x;
        if (p.y < yMin) yMin = p.y;
        if (p.x > xMax) xMax = p.x;
        if (p.y > yMax) yMax = p.y;
      });
      const prevBBox = currentMaskBBoxRef.current || { xMin, yMin, xMax, yMax };
      finalBBox = {
        xMin: Math.min(prevBBox.xMin, xMin),
        yMin: Math.min(prevBBox.yMin, yMin),
        xMax: Math.max(prevBBox.xMax, xMax),
        yMax: Math.max(prevBBox.yMax, yMax)
      };
    } else { // SUBTRACT
      finalMask = new Uint8ClampedArray(polyMask.length);
      const prev = currentMaskDataRef.current;
      for (let i = 0; i < finalMask.length; i++) {
        finalMask[i] = (prev[i] === 255 && polyMask[i] !== 255) ? 255 : 0;
      }
      finalBBox = computeBoundingBoxFromMask(finalMask, offscreen.width, offscreen.height);
    }

    if (!finalBBox) {
      currentMaskDataRef.current = null;
      currentMaskBBoxRef.current = null;
      activeRoomMaskCanvasRef.current = null;
      setPolygonPoints([]);
      addLog('warn', 'La selección ha quedado completamente vacía tras la sustracción.');
      return;
    }

    currentMaskDataRef.current = finalMask;
    currentMaskBBoxRef.current = finalBBox;

    let finalFillCount = 0;
    for (let i = 0; i < finalMask.length; i++) {
      if (finalMask[i] === 255) finalFillCount++;
    }

    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = offscreen.width;
    maskCanvas.height = offscreen.height;
    const mCtx = maskCanvas.getContext('2d');
    if (mCtx) {
      const mImgData = mCtx.createImageData(offscreen.width, offscreen.height);
      const mPixels = mImgData.data;
      for (let i = 0; i < mPixels.length; i += 4) {
        const idx = i / 4;
        if (finalMask[idx] === 255) {
          mPixels[i] = 16;      // R
          mPixels[i+1] = 185;  // G
          mPixels[i+2] = 129;  // B
          mPixels[i+3] = 100;  // A
        }
      }
      mCtx.putImageData(mImgData, 0, 0);

      mCtx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
      mCtx.lineWidth = 3;
      mCtx.shadowColor = '#10b981';
      mCtx.shadowBlur = 6;
      mCtx.beginPath();
      mCtx.moveTo(polygonPoints[0].x, polygonPoints[0].y);
      for (let i = 1; i < polygonPoints.length; i++) {
        mCtx.lineTo(polygonPoints[i].x, polygonPoints[i].y);
      }
      mCtx.closePath();
      mCtx.stroke();

      activeRoomMaskCanvasRef.current = maskCanvas;
    }

    // Reset Monte Carlo Simulation state for this new room
    simPointsTotalRef.current = 0;
    simPointsInsideRef.current = 0;
    setSimPointsTotal(0);
    setSimPointsInside(0);
    setSimEstimatedArea(0);
    setSimCompleted(false);
    setIsSimulating(false);

    const ix = Math.floor((finalBBox.xMin + finalBBox.xMax) / 2);
    const iy = Math.floor((finalBBox.yMin + finalBBox.yMax) / 2);
    setCustomRoomName(iy < 450 ? 'Habitación Manual' : 'Área Manual');

    let simCanvas = simPointsCanvasRef.current;
    if (!simCanvas) {
      simCanvas = document.createElement('canvas');
      simCanvas.width = offscreen.width;
      simCanvas.height = offscreen.height;
      simPointsCanvasRef.current = simCanvas;
    } else {
      simCanvas.getContext('2d')?.clearRect(0, 0, simCanvas.width, simCanvas.height);
    }

    setPolygonPoints([]);
    addLog('success', `Fusor de polígono manual exitoso (${finalFillCount.toLocaleString()} px²).`);
  };

  // --- FLOOD FILL INTERACTION OPERATOR ---
  const handleFloodFillAt = useCallback((imgPt: Point, fusionMode: 'REPLACE' | 'ADD' | 'SUBTRACT' = 'REPLACE') => {
    const offscreen = offscreenCanvasRef.current;
    const imgDataRaw = blueprintImgDataRef.current;
    if (!offscreen || !imgDataRaw) return;

    const ix = Math.floor(imgPt.x);
    const iy = Math.floor(imgPt.y);

    addLog('info', `Calculando inundación en (${ix}, ${iy}) con tolerancia ${tolerance}...`);
    
    const result = queueBasedFloodFill(ix, iy, offscreen.width, offscreen.height, imgDataRaw, tolerance);
    
    if (!result) {
      addLog('warn', 'La celda seleccionada es demasiado oscura (Pared) o está fuera de los límites. Clic en espacio libre.');
      return;
    }

    const { mask, boundingBox, fillCount } = result;

    let finalMask: Uint8ClampedArray;
    let finalBBox: { xMin: number; yMin: number; xMax: number; yMax: number } | null;

    if (fusionMode === 'REPLACE' || !currentMaskDataRef.current) {
      finalMask = mask;
      finalBBox = boundingBox;
    } else if (fusionMode === 'ADD') {
      finalMask = new Uint8ClampedArray(mask.length);
      const prev = currentMaskDataRef.current;
      for (let i = 0; i < finalMask.length; i++) {
        finalMask[i] = (prev[i] === 255 || mask[i] === 255) ? 255 : 0;
      }
      const prevBBox = currentMaskBBoxRef.current || boundingBox;
      finalBBox = {
        xMin: Math.min(prevBBox.xMin, boundingBox.xMin),
        yMin: Math.min(prevBBox.yMin, boundingBox.yMin),
        xMax: Math.max(prevBBox.xMax, boundingBox.xMax),
        yMax: Math.max(prevBBox.yMax, boundingBox.yMax)
      };
    } else { // SUBTRACT
      finalMask = new Uint8ClampedArray(mask.length);
      const prev = currentMaskDataRef.current;
      for (let i = 0; i < finalMask.length; i++) {
        finalMask[i] = (prev[i] === 255 && mask[i] !== 255) ? 255 : 0;
      }
      finalBBox = computeBoundingBoxFromMask(finalMask, offscreen.width, offscreen.height);
    }

    if (!finalBBox) {
      currentMaskDataRef.current = null;
      currentMaskBBoxRef.current = null;
      activeRoomMaskCanvasRef.current = null;
      addLog('info', 'La selección activa ha quedado vacía.');
      return;
    }

    currentMaskDataRef.current = finalMask;
    currentMaskBBoxRef.current = finalBBox;

    let finalFillCount = 0;
    for (let i = 0; i < finalMask.length; i++) {
      if (finalMask[i] === 255) finalFillCount++;
    }

    addLog('success', `Área inundada y fusionada con éxito: ${finalFillCount} píxeles totales marcados.`);

    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = offscreen.width;
    maskCanvas.height = offscreen.height;
    const mCtx = maskCanvas.getContext('2d');
    if (mCtx) {
      const mImgData = mCtx.createImageData(offscreen.width, offscreen.height);
      const data = mImgData.data;
      
      for (let i = 0; i < finalMask.length; i++) {
        if (finalMask[i] === 255) {
          const idx = i * 4;
          data[idx] = 16;      // R
          data[idx+1] = 185;  // G
          data[idx+2] = 129;  // B
          data[idx+3] = 100;  // A
        }
      }
      mCtx.putImageData(mImgData, 0, 0);
      
      mCtx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
      mCtx.lineWidth = 3;
      mCtx.shadowColor = '#10b981';
      mCtx.shadowBlur = 6;
      
      activeRoomMaskCanvasRef.current = maskCanvas;
    }

    // Reset Monte Carlo Simulation state for this new room
    simPointsTotalRef.current = 0;
    simPointsInsideRef.current = 0;
    setSimPointsTotal(0);
    setSimPointsInside(0);
    setSimEstimatedArea(0);
    setSimCompleted(false);
    setIsSimulating(false);

    if (iy < 450) {
      setCustomRoomName(ix < 650 ? 'Salón de Estar' : 'Sectores Cocina');
    } else {
      setCustomRoomName(ix < 650 ? 'Baño / Pasillo' : 'Habitación Principal');
    }

    const simCanvas = document.createElement('canvas');
    simCanvas.width = offscreen.width;
    simCanvas.height = offscreen.height;
    simPointsCanvasRef.current = simCanvas;

  }, [tolerance, addLog]);

  // --- DOCUMENT MANAGER (multi-blueprint) ---
  // Point all working refs/state at a given document.
  const activateDoc = useCallback((meta: DocMeta) => {
    const data = docDataRef.current.get(meta.id);
    if (!data) return;
    offscreenCanvasRef.current = data.offscreen;
    blueprintImgDataRef.current = data.imgData;
    parsedSegmentsRef.current = data.segments;
    parsedTextsRef.current = data.texts;

    // Reset transient selection / simulation + cached per-area renders
    currentMaskDataRef.current = null;
    currentMaskBBoxRef.current = null;
    activeRoomMaskCanvasRef.current = null;
    simPointsCanvasRef.current = null;
    savedAreaCanvasesRef.current.clear();
    simPointsTotalRef.current = 0;
    simPointsInsideRef.current = 0;

    setActiveDocId(meta.id);
    setFileName(meta.fileName);
    setScale(meta.scale);
    setIsScaleConfigured(meta.isScaleConfigured);
    setSavedAreas(meta.savedAreas);
    setCotaCandidates(meta.cotaCandidates);
    setPanX(meta.pan.x);
    setPanY(meta.pan.y);
    setZoom(meta.zoom);
    setPolygonPoints([]);
    setCalibPoints([]);
    setSimPointsTotal(0);
    setSimPointsInside(0);
    setSimEstimatedArea(0);
    setSimCompleted(false);
    setIsSimulating(false);
    setActiveMode(meta.isScaleConfigured ? 'SELECT_ROOM' : 'CALIBRATE');
  }, []);

  // Save the live working state back into the active document's metadata.
  const persistActiveDoc = useCallback(() => {
    if (!activeDocId) return;
    setDocs(prev => prev.map(d => d.id === activeDocId ? {
      ...d, scale, isScaleConfigured, savedAreas, cotaCandidates,
      pan: { x: panX, y: panY }, zoom
    } : d));
  }, [activeDocId, scale, isScaleConfigured, savedAreas, cotaCandidates, panX, panY, zoom]);

  const registerDoc = useCallback((name: string, data: DocData, candidates: CotaMatch[]) => {
    persistActiveDoc();
    const id = Math.random().toString(36).slice(2);
    docDataRef.current.set(id, data);
    const meta: DocMeta = {
      id,
      fileName: name,
      scale: candidates.length > 0 ? candidates[0].scale : 80,
      isScaleConfigured: false,
      savedAreas: [],
      cotaCandidates: candidates,
      pan: { x: 80, y: 40 },
      zoom: 0.75
    };
    setDocs(prev => [...prev, meta]);
    activateDoc(meta);
  }, [persistActiveDoc, activateDoc]);

  const switchDoc = useCallback((id: string) => {
    if (id === activeDocId) return;
    persistActiveDoc();
    const meta = docs.find(d => d.id === id);
    if (meta) activateDoc(meta);
  }, [activeDocId, docs, persistActiveDoc, activateDoc]);

  const removeDoc = useCallback((id: string) => {
    const remaining = docs.filter(d => d.id !== id);
    docDataRef.current.delete(id);
    setDocs(remaining);
    if (id === activeDocId) {
      if (remaining.length > 0) {
        activateDoc(remaining[remaining.length - 1]);
      } else {
        offscreenCanvasRef.current = null;
        blueprintImgDataRef.current = null;
        parsedSegmentsRef.current = [];
        parsedTextsRef.current = [];
        currentMaskDataRef.current = null;
        currentMaskBBoxRef.current = null;
        activeRoomMaskCanvasRef.current = null;
        simPointsCanvasRef.current = null;
        setActiveDocId(null);
        setFileName('');
        setSavedAreas([]);
        setCotaCandidates([]);
        setIsScaleConfigured(false);
        setSimEstimatedArea(0);
        setSimPointsTotal(0);
      }
    }
  }, [docs, activeDocId, activateDoc]);

  // --- DRAG AND PULL FILE HANDLING (PDF and Images) ---
  const processUploadedFile = useCallback((file: File) => {
    if (!file) return;
    setFileName(file.name);
    setIsProcessing(true);
    setProcessingStatus('Inicializando cargador de archivos...');

    const reader = new FileReader();

    if (file.type === 'application/pdf') {
      // Async wrapper function to wait for PDF.js to load from the CDN
      const startProcessingPDF = async () => {
        let activePdfjsLib = (window as any).pdfjsLib;
        if (!activePdfjsLib) {
          setProcessingStatus('Conectando con biblioteca PDF.js (retrying)...');
          for (let pulse = 0; pulse < 15; pulse++) { // Up to 3 seconds retry pulse
            await new Promise(r => setTimeout(r, 200));
            activePdfjsLib = (window as any).pdfjsLib;
            if (activePdfjsLib) break;
          }
        }

        if (!activePdfjsLib) {
          addLog('error', 'El motor PDF.js está tardando en cargar desde el CDN. Verifique su red e inténtelo de nuevo.');
          setIsProcessing(false);
          return;
        }

        // Set workerSrc securely
        activePdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js';

        reader.onload = async (e) => {
          try {
            setProcessingStatus('Leyendo flujo binario del archivo PDF...');
            const arrayBuffer = e.target?.result as ArrayBuffer;
            const pdfjsLib = activePdfjsLib;

            const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
            const pdf = await loadingTask.promise;
            addLog('info', `PDF Cargado con éxito (${pdf.numPages} pg). Procesando Página 1...`);

            setProcessingStatus('Decodificando gráficos vectoriales y texto...');
          const page = await pdf.getPage(1);
          
          // Render page to offscreen canvas
          const viewportScale = 2.0; // Render at 2.0x scale for high CAD accuracy
          const viewport = page.getViewport({ scale: viewportScale });
          
          const offscreen = document.createElement('canvas');
          offscreen.width = viewport.width;
          offscreen.height = viewport.height;
          const ctx = offscreen.getContext('2d');
          
          if (!ctx) throw new Error('No se pudo inicializar contexto 2D');
          
          setProcessingStatus('Dibujando rasterización de alta fidelidad...');
          await page.render({ canvasContext: ctx, viewport }).promise;
          offscreenCanvasRef.current = offscreen;

          // Cache RGBA pixel buffer
          const imgData = ctx.getImageData(0, 0, offscreen.width, offscreen.height);
          blueprintImgDataRef.current = imgData.data;

          // EXTRACT VECTORS FOR SCALE CALCULATION
          setProcessingStatus('Compilando geometría vectorial (Híbrida CAD)...');
          const opList = await page.getOperatorList();
          const segments: Segment[] = [];
          let currentPt: Point = { x: 0, y: 0 };
          const OPS = pdfjsLib.OPS;

          for (let i = 0; i < opList.fnArray.length; i++) {
            const fn = opList.fnArray[i];
            const args = opList.argsArray[i];

            if (fn === OPS.moveTo) {
              currentPt = { x: args[0], y: args[1] };
            } else if (fn === OPS.lineTo) {
              const nextPt = { x: args[0], y: args[1] };
              segments.push({ p1: { ...currentPt }, p2: { ...nextPt } });
              currentPt = nextPt;
            } else if (fn === OPS.constructPath) {
              const pathOps = args[0];
              const pathArgs = args[1];
              let argIdx = 0;
              let pathCurrentPt = { x: 0, y: 0 };

              for (let opIdx = 0; opIdx < pathOps.length; opIdx++) {
                const op = pathOps[opIdx];
                if (op === 1) { // moveTo
                  pathCurrentPt = { x: pathArgs[argIdx], y: pathArgs[argIdx+1] };
                  argIdx += 2;
                } else if (op === 2) { // lineTo
                  const nextPt = { x: pathArgs[argIdx], y: pathArgs[argIdx+1] };
                  segments.push({ p1: { ...pathCurrentPt }, p2: { ...nextPt } });
                  pathCurrentPt = nextPt;
                  argIdx += 2;
                } else if (op === 3) { // bezierCurveTo
                  argIdx += 6;
                } else if (op === 4) { // quadraticCurveTo
                  argIdx += 4;
                }
              }
            }
          }

          // Transformed segments to high-res offscreen rendering space
          const convertPDFPt = (px: number, py: number): Point => {
            const [vx, vy] = viewport.convertToViewportPoint(px, py);
            return { x: vx, y: vy };
          };

          const convertedSegments = segments.map(seg => ({
            p1: convertPDFPt(seg.p1.x, seg.p1.y),
            p2: convertPDFPt(seg.p2.x, seg.p2.y)
          }));

          parsedSegmentsRef.current = convertedSegments;
          addLog('success', `PDF Vectorizado: ${convertedSegments.length} vectores lineales cargados en memoria de precisión.`);

          // EXTRACT DIMENSION LABELS
          setProcessingStatus('Filtrando textos de cotas acotadas...');
          const textContent = await page.getTextContent();
          const candidates: CotaMatch[] = [];

          textContent.items.forEach((item: any) => {
            const txt = item.str.trim();
            // Match decimal layout representing standard meters (e.g. "4.25", "12,50 m")
            const match = txt.match(/^(\d{1,2})[.,](\d{2})\s*(m|mtrs)?$/i);
            if (match) {
              const value = parseFloat(match[1] + '.' + match[2]);
              if (value > 0.5 && value < 45.0) { // realistic room bounds
                // Convert text placement
                const [sx, sy, , , tx, ty] = item.transform;
                const canvasPt = convertPDFPt(tx, ty);

                // Find a nearby parallel vector segment to match this number
                let bestDistance = 80; // search radius in pixels
                let bestSegment: Segment | null = null;

                convertedSegments.forEach(seg => {
                  const mx = (seg.p1.x + seg.p2.x) / 2;
                  const my = (seg.p1.y + seg.p2.y) / 2;
                  const d = euclideanDistance(canvasPt, { x: mx, y: my });
                  if (d < bestDistance) {
                    // Check if segment is horizontal or vertical
                    const dx = Math.abs(seg.p1.x - seg.p2.x);
                    const dy = Math.abs(seg.p1.y - seg.p2.y);
                    if (dx > 10 || dy > 10) {
                      bestDistance = d;
                      bestSegment = seg;
                    }
                  }
                });

                if (bestSegment) {
                  const pSeg: Segment = bestSegment;
                  const pixelLen = euclideanDistance(pSeg.p1, pSeg.p2);
                  const calcScale = pixelLen / value;
                  
                  // Simple evaluation scoring
                  const conf = Math.max(20, Math.round(100 - bestDistance - Math.abs(calcScale - 100)/5));

                  candidates.push({
                    id: Math.random().toString(),
                    text: txt,
                    value,
                    point: canvasPt,
                    lineStart: pSeg.p1,
                    lineEnd: pSeg.p2,
                    pixelLength: pixelLen,
                    scale: calcScale,
                    confidence: Math.min(100, Math.max(10, conf))
                  });
                }
              }
            }
          });

          // Sort by confidence and register as a new document
          candidates.sort((a,b) => b.confidence - a.confidence);
          registerDoc(file.name, { offscreen, imgData: imgData.data, segments: convertedSegments, texts: textContent.items }, candidates);
          addLog('success', `Plano cargado: ${file.name}. Calibra la escala para empezar.`);

        } catch (err: any) {
          addLog('error', `Error procesando PDF vectorial: ${err.message}`);
        } finally {
          setIsProcessing(false);
        }
      };
      reader.readAsArrayBuffer(file);
    };
    startProcessingPDF();

    } else if (file.type.startsWith('image/')) {
      // JPG / PNG handling
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          try {
            setProcessingStatus('Importando matriz de píxeles...');
            const offscreen = document.createElement('canvas');
            offscreen.width = img.width;
            offscreen.height = img.height;
            const ctx = offscreen.getContext('2d');
            if (!ctx) return;

            ctx.drawImage(img, 0, 0);

            // Cache RGBA data and register as a new document
            const imgData = ctx.getImageData(0, 0, offscreen.width, offscreen.height);
            registerDoc(file.name, { offscreen, imgData: imgData.data, segments: [], texts: [] }, []);
            addLog('success', `Imagen cargada: ${file.name}. Calibra la escala para empezar.`);
            setIsProcessing(false);

          } catch (err: any) {
            addLog('error', `Error al cargar la imagen: ${err.message}`);
            setIsProcessing(false);
          }
        };
        img.src = e.target?.result as string;
      };
      reader.readAsDataURL(file);
    } else {
      addLog('error', 'El archivo no es soportado. Formatos válidos: PDF o Imágenes (PNG, JPG, BMP).');
      setIsProcessing(false);
    }
  }, [registerDoc, addLog]);

  // Process several dropped/selected files in sequence
  const processFiles = useCallback((files: FileList | File[]) => {
    Array.from(files).forEach(f => processUploadedFile(f));
  }, [processUploadedFile]);

  // --- MANUAL CALIBRATION SAVE OPERATOR ---
  const handleSaveManualCalibration = () => {
    if (calibPoints.length < 2) return;
    const dist = parseFloat(calibDistanceInput);
    if (isNaN(dist) || dist <= 0) {
      addLog('error', 'El segmento nominal de distancia ingresado debe ser positivo.');
      return;
    }

    const pXLen = euclideanDistance(calibPoints[0], calibPoints[1]);
    const computedScale = pXLen / dist;
    setScale(computedScale);
    setIsScaleConfigured(true);
    setCalibPoints([]);
    setShowCalibDialog(false);
    setActiveMode('SELECT_ROOM'); // Transition to room selection mode auto
    
    addLog('success', `Calibración completada con éxito: ${computedScale.toFixed(2)} px/m (${dist.toFixed(2)}m = ${pXLen.toFixed(1)}px). ¡Ya puede trazar áreas de forma precisa!`);
  };

  // --- SIMULATION STEP ACTION / HEURISTICS ---
  useEffect(() => {
    let animId: number;
    const offscreen = offscreenCanvasRef.current;
    const mask = currentMaskDataRef.current;
    const bbox = currentMaskBBoxRef.current;
    const simCanvas = simPointsCanvasRef.current;

    if (!isSimulating || !offscreen || !mask || !bbox || !simCanvas) return;

    const simCtx = simCanvas.getContext('2d');
    if (!simCtx) return;

    // Calculate Bounding Box areas
    const lx = bbox.xMin;
    const rx = bbox.xMax;
    const ty = bbox.yMin;
    const by = bbox.yMax;
    const wPx = rx - lx;
    const hPx = by - ty;

    const wM = wPx / scale;
    const hM = hPx / scale;
    const bboxAreaM2 = wM * hM;

    let lastUpdate = 0;

    const stepSimulation = () => {
      // Shoot K random points inside this bounding box
      for (let i = 0; i < simRate; i++) {
        const px = lx + Math.random() * wPx;
        const py = ty + Math.random() * hPx;
        
        const idx = Math.floor(py) * offscreen.width + Math.floor(px);
        const inside = mask[idx] === 255;

        if (inside) {
          simPointsInsideRef.current++;
          // Draw bright emerald dot
          simCtx.fillStyle = 'rgba(16, 185, 129, 0.75)';
          simCtx.fillRect(px - 1, py - 1, 2, 2);
        } else {
          // Draw subtle translucent red dot to illustrate bounding box boundaries
          simCtx.fillStyle = 'rgba(239, 68, 68, 0.08)';
          simCtx.fillRect(px - 1, py - 1, 1.8, 1.8);
        }
        simPointsTotalRef.current++;
      }

      // Update calculations inside throttled React state to prevent render-cluttering
      const total = simPointsTotalRef.current;
      const inside = simPointsInsideRef.current;
      const ratio = total === 0 ? 0 : inside / total;
      const estArea = ratio * bboxAreaM2;

      const now = performance.now();
      const isDone = total >= SIM_TARGET_POINTS;
      if (now - lastUpdate > 150 || isDone) {
        lastUpdate = now;
        setSimPointsTotal(total);
        setSimPointsInside(inside);
        setSimEstimatedArea(estArea);
      }

      // Check convergence properties (or total points limit)
      if (total >= SIM_TARGET_POINTS) {
        setIsSimulating(false);
        setSimCompleted(true);
        addLog('success', `Simulación finalizada (${(SIM_TARGET_POINTS/1000)}K puntos). Área estimada: ${estArea.toFixed(2)} m².`);
      } else {
        animId = requestAnimationFrame(stepSimulation);
      }
    };

    animId = requestAnimationFrame(stepSimulation);

    return () => cancelAnimationFrame(animId);
  }, [isSimulating, scale, simRate, addLog]);

  // --- SAVE MEASURED ROOM STATE ---
  const handleSaveMeasuredArea = () => {
    if (!currentMaskDataRef.current || !currentMaskBBoxRef.current) return;
    
    const colors = [
      'rgba(16, 185, 129, 0.3)', // Emerald
      'rgba(56, 189, 248, 0.3)', // Sky
      'rgba(244, 63, 94, 0.3)',  // Rose
      'rgba(234, 179, 8, 0.3)',  // Yellow
      'rgba(168, 85, 247, 0.3)', // Purple
      'rgba(249, 115, 22, 0.3)'  // Orange
    ];
    const itemColor = colors[savedAreas.length % colors.length];

    const newArea: SavedArea = {
      id: Math.random().toString(),
      name: customRoomName,
      estimatedArea: simEstimatedArea,
      pointsTotal: simPointsTotal,
      pointsInside: simPointsInside,
      boundingBox: { ...currentMaskBBoxRef.current },
      color: itemColor,
      // Compress/cache structures
      maskWidth: offscreenCanvasRef.current!.width,
      maskHeight: offscreenCanvasRef.current!.height,
      maskData: new Uint8ClampedArray(currentMaskDataRef.current),
      maskX: 0,
      maskY: 0
    };

    setSavedAreas(prev => [...prev, newArea]);
    addLog('success', `Área guardada: "${customRoomName}" con ${simEstimatedArea.toFixed(2)} m²`);

    // Reset active simulation views
    currentMaskDataRef.current = null;
    currentMaskBBoxRef.current = null;
    activeRoomMaskCanvasRef.current = null;
    simPointsCanvasRef.current = null;
    setSimPointsTotal(0);
    setSimPointsInside(0);
    setSimEstimatedArea(0);
  };

  // --- CANVAS INTEGRATION DRAW LOOP ---
  useEffect(() => {
    const canvas = mainCanvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;

    const drawLoop = () => {
      // Clear main canvas coordinates
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      ctx.save();
      // Apply translation matrices (Pan and Zoom)
      ctx.translate(panX, panY);
      ctx.scale(zoom, zoom);

      // 1. Draw the actual background blueprint floorplan
      const offscreen = offscreenCanvasRef.current;
      if (offscreen) {
        ctx.drawImage(offscreen, 0, 0);

        // 2. Draw cached highlighting overlays of all saved areas
        savedAreas.forEach(area => {
          const isHovered = area.id === hoveredSavedAreaId;
          
          ctx.save();
          
          // Get or create cached offscreen canvas representing the exact precise mask
          let cachedCanvas = savedAreaCanvasesRef.current.get(area.id);
          if (!cachedCanvas) {
            cachedCanvas = document.createElement('canvas');
            cachedCanvas.width = area.maskWidth;
            cachedCanvas.height = area.maskHeight;
            const cCtx = cachedCanvas.getContext('2d');
            if (cCtx) {
              const imgData = cCtx.createImageData(area.maskWidth, area.maskHeight);
              const data = imgData.data;
              
              let r = 16, g = 185, b = 129;
              const matches = area.color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
              if (matches) {
                r = parseInt(matches[1]);
                g = parseInt(matches[2]);
                b = parseInt(matches[3]);
              }
              
              const maskData = area.maskData;
              for (let i = 0; i < maskData.length; i++) {
                if (maskData[i] === 255) {
                  const idx = i * 4;
                  data[idx] = r;
                  data[idx+1] = g;
                  data[idx+2] = b;
                  data[idx+3] = 95; // clean translucent opacity
                }
              }
              cCtx.putImageData(imgData, 0, 0);
            }
            savedAreaCanvasesRef.current.set(area.id, cachedCanvas);
          }

          // Draw precise mask with subtle hover glow effects
          if (isHovered) {
            ctx.shadowColor = '#0ea5e9';
            ctx.shadowBlur = 10 / zoom;
          }
          ctx.drawImage(cachedCanvas, 0, 0);
          
          // Draw neat floating glass tag at the centroid
          const cx = Math.floor((area.boundingBox.xMin + area.boundingBox.xMax) / 2);
          const cy = Math.floor((area.boundingBox.yMin + area.boundingBox.yMax) / 2);

          // Minimalist label: constant on-screen size (readable at any zoom).
          // Two lines — area value (large) and room name (smaller) — so long names never overflow.
          const valueLbl = `${area.estimatedArea.toFixed(2)} m²`;
          const nameLbl = area.name;
          const fpx = 17 / zoom;        // value font ~17px on screen
          const fpxName = 11 / zoom;    // name font ~11px on screen
          const padX = 12 / zoom;
          const padY = 9 / zoom;
          const gap = 4 / zoom;

          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = `800 ${fpx}px "Inter", sans-serif`;
          const wValue = ctx.measureText(valueLbl).width;
          ctx.font = `500 ${fpxName}px "Inter", sans-serif`;
          const wName = ctx.measureText(nameLbl).width;

          const boxW = Math.max(wValue, wName) + padX * 2;
          const boxH = fpx + fpxName + gap + padY * 2;

          ctx.fillStyle = isHovered ? 'rgba(8, 12, 20, 0.92)' : 'rgba(10, 10, 10, 0.82)';
          ctx.strokeStyle = isHovered ? '#38bdf8' : 'rgba(16, 185, 129, 0.35)';
          ctx.lineWidth = 1.25 / zoom;
          ctx.beginPath();
          ctx.roundRect(cx - boxW / 2, cy - boxH / 2, boxW, boxH, 8 / zoom);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#34d399';
          ctx.font = `800 ${fpx}px "Inter", sans-serif`;
          ctx.fillText(valueLbl, cx, cy - boxH / 2 + padY + fpx / 2);

          ctx.fillStyle = 'rgba(255,255,255,0.65)';
          ctx.font = `500 ${fpxName}px "Inter", sans-serif`;
          ctx.fillText(nameLbl, cx, cy + boxH / 2 - padY - fpxName / 2);

          ctx.restore();
        });

        // 3. Draw active Room flood fill selection (if active and not simulating)
        const maskCanvas = activeRoomMaskCanvasRef.current;
        if (maskCanvas && !isSimulating) {
          ctx.drawImage(maskCanvas, 0, 0);
        }

        // 4. Draw Monte Carlo points canvas overlay (if active)
        const simCanvas = simPointsCanvasRef.current;
        if (simCanvas) {
          ctx.drawImage(simCanvas, 0, 0);
        }

        // 5. Draw parsed PDF dimension helpers if enabled
        if (showVectors) {
          ctx.save();
          ctx.lineWidth = 1.5;
          parsedSegmentsRef.current.forEach(seg => {
            ctx.strokeStyle = 'rgba(236, 72, 153, 0.45)'; // translucent pink vectors
            ctx.beginPath();
            ctx.moveTo(seg.p1.x, seg.p1.y);
            ctx.lineTo(seg.p2.x, seg.p2.y);
            ctx.stroke();
          });

          // Draw cota bubbles
          cotaCandidates.forEach(cand => {
            ctx.fillStyle = 'rgba(124, 58, 237, 0.85)'; // purple bubble
            ctx.fillRect(cand.point.x - 22, cand.point.y - 10, 44, 20);
            ctx.strokeStyle = '#ffffff';
            ctx.strokeRect(cand.point.x - 22, cand.point.y - 10, 44, 20);
            ctx.fillStyle = '#ffffff';
            ctx.font = '9px "JetBrains Mono", monospace';
            ctx.fillText(cand.value.toFixed(2), cand.point.x - 17, cand.point.y + 4);
          });
          ctx.restore();
        }

        // 6. Draw manual calibration points
        if (activeMode === 'CALIBRATE' && calibPoints.length > 0) {
          ctx.save();
          ctx.fillStyle = '#ef4444';
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 2.5;

          // Draw point bullets
          calibPoints.forEach(pt => {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 6 / zoom, 0, 2*Math.PI);
            ctx.fill();
          });

          // Draw bridging guideline
          if (calibPoints.length === 1) {
            ctx.setLineDash([5, 5]);
            ctx.beginPath();
            ctx.moveTo(calibPoints[0].x, calibPoints[0].y);
            const targetX = snappedPointRef.current ? snappedPointRef.current.x : currentMouseEventRef.current.x;
            const targetY = snappedPointRef.current ? snappedPointRef.current.y : currentMouseEventRef.current.y;
            ctx.lineTo(targetX, targetY);
            ctx.stroke();
          } else if (calibPoints.length === 2) {
            ctx.beginPath();
            ctx.moveTo(calibPoints[0].x, calibPoints[0].y);
            ctx.lineTo(calibPoints[1].x, calibPoints[1].y);
            ctx.stroke();
          }
          ctx.restore();
        }

        // 6.5. Draw manual polygon guidelines if selectionMethod is manual and not empty
        if (activeMode === 'SELECT_ROOM' && selectionMethod === 'MANUAL' && polygonPoints.length > 0) {
          ctx.save();
          ctx.strokeStyle = '#10b981';
          ctx.lineWidth = 2.5 / zoom;
          ctx.fillStyle = 'rgba(16, 185, 129, 0.15)';
          
          ctx.beginPath();
          ctx.moveTo(polygonPoints[0].x, polygonPoints[0].y);
          for (let i = 1; i < polygonPoints.length; i++) {
            ctx.lineTo(polygonPoints[i].x, polygonPoints[i].y);
          }
          
          // Draw line to current cursor
          if (currentMouseEventRef.current) {
            const nextX = snappedPointRef.current ? snappedPointRef.current.x : currentMouseEventRef.current.x;
            const nextY = snappedPointRef.current ? snappedPointRef.current.y : currentMouseEventRef.current.y;
            ctx.lineTo(nextX, nextY);
          }
          
          ctx.stroke();

          // Edge length labels (in meters): each fixed side + the live segment to the cursor
          if (scale > 0) {
            const drawLen = (ax: number, ay: number, bx: number, by: number, live: boolean) => {
              const meters = euclideanDistance({ x: ax, y: ay }, { x: bx, y: by }) / scale;
              if (!isFinite(meters) || meters <= 0) return;
              const mx = (ax + bx) / 2, my = (ay + by) / 2;
              const txt = `${meters.toFixed(2)} m`;
              const fpx = 12 / zoom;
              ctx.font = `bold ${fpx}px "JetBrains Mono", monospace`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              const w = ctx.measureText(txt).width;
              const padX = 5 / zoom, h = fpx + 6 / zoom;
              ctx.fillStyle = live ? 'rgba(245,158,11,0.95)' : 'rgba(10,10,10,0.88)';
              ctx.strokeStyle = live ? '#f59e0b' : 'rgba(16,185,129,0.5)';
              ctx.lineWidth = 1 / zoom;
              ctx.beginPath();
              ctx.roundRect(mx - w / 2 - padX, my - h / 2, w + padX * 2, h, 4 / zoom);
              ctx.fill();
              ctx.stroke();
              ctx.fillStyle = live ? '#1a1a1a' : '#34d399';
              ctx.fillText(txt, mx, my);
            };

            for (let i = 0; i < polygonPoints.length - 1; i++) {
              drawLen(polygonPoints[i].x, polygonPoints[i].y, polygonPoints[i + 1].x, polygonPoints[i + 1].y, false);
            }

            // Live segment: last fixed vertex -> cursor (or -> point #1 when hovering to close)
            const last = polygonPoints[polygonPoints.length - 1];
            const closing = !!(snappedPointRef.current && polygonPoints.length >= 3 &&
              snappedPointRef.current.x === polygonPoints[0].x && snappedPointRef.current.y === polygonPoints[0].y);
            if (closing) {
              drawLen(last.x, last.y, polygonPoints[0].x, polygonPoints[0].y, true);
            } else {
              const cxL = snappedPointRef.current ? snappedPointRef.current.x : currentMouseEventRef.current.x;
              const cyL = snappedPointRef.current ? snappedPointRef.current.y : currentMouseEventRef.current.y;
              drawLen(last.x, last.y, cxL, cyL, true);
            }

            // restore text defaults for subsequent vertex labels
            ctx.textAlign = 'left';
            ctx.textBaseline = 'alphabetic';
          }

          // Draw vertex handles
          polygonPoints.forEach((p, idx) => {
            const isFirst = idx === 0;
            const isClosingHover = isFirst && snappedPointRef.current && (snappedPointRef.current.x === p.x && snappedPointRef.current.y === p.y);

            ctx.beginPath();
            if (isClosingHover) {
              // Pulsing halo and larger shape
              ctx.arc(p.x, p.y, 10 / zoom, 0, 2 * Math.PI);
              ctx.fillStyle = 'rgba(245, 158, 11, 0.4)'; // Amber outer ring
              ctx.fill();
              
              ctx.beginPath();
              ctx.arc(p.x, p.y, 6 / zoom, 0, 2 * Math.PI);
              ctx.fillStyle = '#f59e0b'; // Amber solid center
            } else {
              ctx.arc(p.x, p.y, 5 / zoom, 0, 2 * Math.PI);
              ctx.fillStyle = '#10b981';
            }
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.5 / zoom;
            ctx.stroke();
            
            // Label point order or close instruction
            ctx.fillStyle = isClosingHover ? '#f59e0b' : '#ffffff';
            ctx.font = `bold ${Math.max(10, 11 / zoom)}px "JetBrains Mono", monospace`;
            if (isClosingHover) {
              ctx.fillText('Cerrar Área', p.x + 12 / zoom, p.y + 4 / zoom);
            } else {
              ctx.fillText((idx + 1).toString(), p.x + 8 / zoom, p.y + 3 / zoom);
            }
          });
          ctx.restore();
        }



        // 8. Draw CAD Snapping Indicator (HUD Reticle)
        const snapPt = snappedPointRef.current;
        if (isSnappingEnabled && snapPt && (activeMode === 'SELECT_ROOM' || activeMode === 'CALIBRATE')) {
          ctx.save();
          ctx.strokeStyle = '#10b981'; // solid green snap target
          ctx.lineWidth = 2;
          
          // Draw intersecting lines
          ctx.beginPath();
          ctx.moveTo(snapPt.x - 16, snapPt.y); ctx.lineTo(snapPt.x + 16, snapPt.y);
          ctx.moveTo(snapPt.x, snapPt.y - 16); ctx.lineTo(snapPt.x, snapPt.y + 16);
          ctx.stroke();

          // Draw square/ring target
          ctx.beginPath();
          ctx.arc(snapPt.y, snapPt.y, 6, 0, 2*Math.PI);
          ctx.strokeRect(snapPt.x - 5, snapPt.y - 5, 10, 10);
          
          // Label text
          ctx.fillStyle = '#10b981';
          ctx.font = 'bold 9px "JetBrains Mono", monospace';
          ctx.fillText('SNAP', snapPt.x + 12, snapPt.y - 8);
          ctx.restore();
        }
      }

      ctx.restore();
      animId = requestAnimationFrame(drawLoop);
    };

    animId = requestAnimationFrame(drawLoop);

    return () => cancelAnimationFrame(animId);
  }, [panX, panY, zoom, activeMode, calibPoints, showVectors, cotaCandidates, scale, savedAreas, hoveredSavedAreaId, isSnappingEnabled, isSimulating, polygonPoints, selectionMethod]);

  // Handle Canvas Resize
  useEffect(() => {
    const canvas = mainCanvasRef.current;
    if (!canvas) return;

    const handleResize = () => {
      canvas.width = canvas.parentElement?.clientWidth || 800;
      canvas.height = canvas.parentElement?.clientHeight || 600;
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // --- MOUSE HANDLERS FOR CANVAS ---
  const handleCanvasMouseDown = (e: MouseEvent<HTMLCanvasElement>) => {
    const canvas = mainCanvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const screenX = e.clientX - rect.left;
    const screenY = e.clientY - rect.top;
    
    // Check click button. Right-click, Space+drag, or Middle-click flags Panning
    if (e.button === 2 || e.button === 1 || activeMode === 'NAVIGATE') {
      isPanningRef.current = true;
      dragStartRef.current = { x: screenX - panX, y: screenY - panY };
      return;
    }

    const imgPt = screenToImage(screenX, screenY);

    // Context CAD checks for Floating Ruler Handle Interaction
    const targetPt = (isSnappingEnabled && snappedPointRef.current) ? snappedPointRef.current : imgPt;

    if (activeMode === 'CALIBRATE') {
      const updated = [...calibPoints, targetPt];
      setCalibPoints(updated);
      if (updated.length === 2) {
        // Trigger distance mapping modal
        setCalibDistanceInput((euclideanDistance(updated[0], updated[1]) / scale).toFixed(2));
        setShowCalibDialog(true);
      }
    } else if (activeMode === 'SELECT_ROOM') {
      if (!isScaleConfigured) {
        addLog('error', 'Por favor, realice la calibración obligatoria de la escala en el plano antes de delimitar de áreas.');
        setActiveMode('CALIBRATE');
        return;
      }

      if (polygonPoints.length >= 3 && (targetPt.x === polygonPoints[0].x && targetPt.y === polygonPoints[0].y)) {
        addLog('success', '¡Polígono cerrado haciendo clic en el punto de inicio!');
        applyManualPolygon(selectionFusionMode);
      } else {
        const updatedPoints = [...polygonPoints, targetPt];
        setPolygonPoints(updatedPoints);
        addLog('info', `Punto #${updatedPoints.length} fijado en polígono. Haga clic en el Punto #1 para cerrar el área, o pulse "Deshacer" para retroceder.`);
      }
    }
  };

  const handleCanvasMouseMove = (e: MouseEvent<HTMLCanvasElement>) => {
    const canvas = mainCanvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const screenX = e.clientX - rect.left;
    const screenY = e.clientY - rect.top;

    if (isPanningRef.current && dragStartRef.current) {
      setPanX(screenX - dragStartRef.current.x);
      setPanY(screenY - dragStartRef.current.y);
      return;
    }

    const imgPt = screenToImage(screenX, screenY);
    currentMouseEventRef.current = imgPt;

    // SNAPPING ENGINE: Search for nearby targets (CAD vectors or extreme dark structures)
    let snappedResult: Point | null = null;

    if (isSnappingEnabled) {
      // 0. Snap to the first polygon vertex to close the area if hovering near it (mínimo 3 vtx)
      if (activeMode === 'SELECT_ROOM' && polygonPoints.length >= 3) {
        if (euclideanDistance(imgPt, polygonPoints[0]) < 18 / zoom) {
          snappedResult = polygonPoints[0];
        }
      }

      // 1. Vector Endpoint snapping
      if (!snappedResult && parsedSegmentsRef.current.length > 0) {
        snappedResult = findNearestVectorEndpoint(imgPt, parsedSegmentsRef.current, 15);
      }

      // 2. Fallback to Image darkest local centroid search
      if (!snappedResult && blueprintImgDataRef.current) {
        snappedResult = findCentroidSnapping(
          imgPt.x,
          imgPt.y,
          offscreenCanvasRef.current!.width,
          offscreenCanvasRef.current!.height,
          blueprintImgDataRef.current,
          10
        );
      }
    }

    snappedPointRef.current = snappedResult;

    // HOVER HIGHLIGHTING OF SAVED AREAS: check if hover coordinate is inside any saved area
    if (activeMode === 'NAVIGATE' && blueprintImgDataRef.current) {
      let foundHoverAreaId: string | null = null;
      const ix = Math.floor(imgPt.x);
      const iy = Math.floor(imgPt.y);

      for (const area of savedAreas) {
        const W = area.maskWidth;
        const H = area.maskHeight;
        if (ix >= area.boundingBox.xMin && ix <= area.boundingBox.xMax &&
            iy >= area.boundingBox.yMin && iy <= area.boundingBox.yMax) {
          const idx = iy * W + ix;
          if (area.maskData[idx] === 255) {
            foundHoverAreaId = area.id;
            break;
          }
        }
      }
      setHoveredSavedAreaId(foundHoverAreaId);
    }
  };

  const handleCanvasMouseUp = () => {
    isPanningRef.current = false;
    dragStartRef.current = null;
  };

  const handleCanvasWheel = (e: WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = mainCanvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const cursorX = e.clientX - rect.left;
    const cursorY = e.clientY - rect.top;

    // Standard Zooming centered around the cursor
    const zoomFactor = e.deltaY < 0 ? 1.12 : 0.88;
    const preZoomImgPt = screenToImage(cursorX, cursorY);

    const calculatedZoom = Math.min(10.0, Math.max(0.15, zoom * zoomFactor));
    setZoom(calculatedZoom);

    // Readjust translation to keep pointing at center
    setPanX(cursorX - preZoomImgPt.x * calculatedZoom);
    setPanY(cursorY - preZoomImgPt.y * calculatedZoom);
  };

  const clearActiveSelection = () => {
    currentMaskDataRef.current = null;
    currentMaskBBoxRef.current = null;
    activeRoomMaskCanvasRef.current = null;
    simPointsCanvasRef.current = null;
    setPolygonPoints([]);
    setSimPointsTotal(0);
    setSimPointsInside(0);
    setSimEstimatedArea(0);
    setSimCompleted(false);
    setIsSimulating(false);
    addLog('info', 'Área de selección y simulación activa reiniciada.');
  };

  // --- MONTE CARLO ERROR MARGIN COMPUTATION ---
  const calculateMargin = (): number => {
    if (simPointsTotal === 0 || simPointsInside === 0) return 0;
    const p = simPointsInside / simPointsTotal;
    const stdErr = Math.sqrt((p * (1 - p)) / simPointsTotal);
    // 95% Confidence interval margin
    const margin = 1.96 * stdErr;
    return (margin / p) * 100;
  };

  return (
    <div id="planimetro-app" className="flex flex-col h-screen overflow-hidden bg-[#050505] text-[#e0e0e0] font-sans select-none">
      
      {/* --- TOP BRAND AND CONTROLS HEADER --- */}
      <header id="app-header" className="h-12 border-b border-[#262626] bg-[#0a0a0a] flex items-center justify-between px-4 shrink-0 z-30 shadow-md">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 bg-emerald-500 rounded flex items-center justify-center shadow-[0_0_8px_rgba(16,185,129,0.4)]">
              <div className="w-2.5 h-2.5 bg-[#0a0a0a] transform rotate-45 animate-pulse"></div>
            </div>
            <span className="font-bold text-xs tracking-tight text-white uppercase">
              PLANIMETRY.AI <span className="text-[#666] font-normal lowercase font-mono">v2.4.0</span>
            </span>
          </div>
          
          <div className="h-4 w-px bg-[#262626]"></div>
          
          {/* Top navigation mode switcher with styling matching theme */}
          <nav className="flex gap-0.5 bg-[#141414] p-0.5 rounded border border-[#262626]">
            <button 
              onClick={() => {
                setActiveMode('SELECT_ROOM');
                addLog('info', 'Delinee el área haciendo clics en el plano siguiendo las esquinas (mínimo 3 vértices). Haga clic de nuevo en el Punto #1 para cerrarla.');
              }}
              className={`px-3 py-1 text-[10px] font-bold rounded transition-all tracking-wider ${activeMode === 'SELECT_ROOM' ? 'bg-[#262626] text-white border border-emerald-500/10' : 'text-[#666] hover:bg-[#1a1a1a] hover:text-[#e0e0e0]'}`}
            >
              DIBUJAR ÁREAS
            </button>
            <button 
              onClick={() => {
                setActiveMode('NAVIGATE');
                addLog('info', 'Modo Navegar. Zoom con rueda. Hover sobre salas cargadas para examinar área.');
              }}
              className={`px-3 py-1 text-[10px] font-bold rounded transition-all tracking-wider ${activeMode === 'NAVIGATE' ? 'bg-[#262626] text-white' : 'text-[#666] hover:bg-[#1a1a1a] hover:text-[#e0e0e0]'}`}
            >
              NAVEGACIÓN
            </button>
            <button 
              onClick={() => {
                setActiveMode('CALIBRATE');
                addLog('info', 'Modo Calibración de Escala. Marque dos puntos de referencia conocidos del plano para calibrar.');
              }}
              className={`px-3 py-1 text-[10px] font-bold rounded transition-all tracking-wider ${activeMode === 'CALIBRATE' ? 'bg-[#262626] text-[#3b82f6]' : 'text-[#666] hover:bg-[#1a1a1a] hover:text-[#e0e0e0]'}`}
            >
              CALIBRAR
            </button>
          </nav>
        </div>

        {/* --- GLOBAL APP TOOLBAR & TELEMETRY --- */}
        <div className="flex items-center gap-5">
          {/* Precision telemetry scale display */}
          <div className="hidden lg:flex items-center gap-2 text-[11px] uppercase tracking-wider text-[#888]">
            <span className={`w-1.5 h-1.5 rounded-full ${isScaleConfigured ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]' : 'bg-amber-500'}`}></span>
            Escala: <span className="text-white font-mono normal-case">{isScaleConfigured ? `${scale.toFixed(1)} px/m` : 'Sin calibrar'}</span>
          </div>

          <div className="flex items-center gap-1.5">
            {/* File upload button (multiple) */}
            <label className="flex items-center gap-1.5 text-[10.5px] uppercase font-bold tracking-wider px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded transition-all cursor-pointer select-none">
              <FileUp className="w-3.5 h-3.5" />
              Cargar Planos
              <input
                type="file"
                accept=".pdf, image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length) {
                    processFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
            </label>
          </div>
        </div>
      </header>

      {/* --- DASHBOARD WRAPPER --- */}
      <div id="app-body" className="flex flex-1 overflow-hidden min-h-0 relative">
        
        {/* --- LEFT CONTROL PANEL / SIDEBAR --- */}
        <aside id="sidebar-panel" className="w-72 bg-[#0a0a0a] border-r border-[#262626] flex flex-col shrink-0 overflow-hidden p-3 gap-3 shadow-2xl">

          {/* DOCUMENTS LIST (switch between loaded blueprints) */}
          {docs.length > 0 && (
            <section className="space-y-2 shrink-0">
              <div className="flex items-center justify-between">
                <label className="text-[10px] text-[#666] uppercase font-extrabold tracking-wider block">
                  Planos
                </label>
                <span className="font-mono text-[9px] text-[#555]">{docs.length}</span>
              </div>
              <div className="space-y-1 max-h-32 overflow-y-auto pr-1">
                {docs.map((d) => {
                  const isActive = d.id === activeDocId;
                  return (
                    <div
                      key={d.id}
                      onClick={() => switchDoc(d.id)}
                      className={`group flex items-center gap-2 p-2 rounded-lg border cursor-pointer transition ${isActive ? 'bg-emerald-950/30 border-emerald-500/40' : 'bg-[#141414] border-[#262626] hover:border-[#3a3a3a]'}`}
                    >
                      <FileText className={`w-4 h-4 shrink-0 ${isActive ? 'text-emerald-400' : 'text-[#666]'}`} />
                      <div className="overflow-hidden flex-1">
                        <p className={`text-[11px] font-semibold truncate ${isActive ? 'text-white' : 'text-[#bbb]'}`}>{d.fileName}</p>
                        <p className={`text-[9px] font-mono ${d.isScaleConfigured ? 'text-emerald-500' : 'text-amber-500'}`}>
                          {d.isScaleConfigured ? 'Calibrado' : 'Sin calibrar'}
                        </p>
                      </div>
                      <button
                        onClick={(e) => { e.stopPropagation(); removeDoc(d.id); }}
                        className="p-0.5 text-[#555] hover:text-rose-500 opacity-0 group-hover:opacity-100 transition"
                        title="Quitar plano"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* SELECTION METHOD CHOOSER (Manual-only layout) */}
          {activeMode === 'SELECT_ROOM' && (
            <section className="space-y-2 animate-fade-in shrink-0">
              <label className="text-[10px] text-emerald-500 uppercase font-extrabold tracking-wider mb-1 block">
                Dibujar Área
              </label>

              <div className="bg-[#141414] border border-[#262626] rounded-lg p-3 space-y-3">
                <div className="flex items-center justify-between text-[11px] pb-2 border-b border-[#1f1f1f]">
                  <span className="text-gray-400">Vértices</span>
                  <span className="font-mono text-emerald-400 font-bold bg-[#0d2216] px-1.5 py-0.5 rounded border border-emerald-500/20">
                    {polygonPoints.length}
                  </span>
                </div>

                {/* Real-time Delineation Metrics */}
                {polygonPoints.length > 0 && (
                  <div className="bg-[#0c0c0c] p-2 rounded border border-[#1f1f1f] space-y-1.5 text-[10px]">
                    {polygonPoints.length >= 2 && scale > 0 && (
                      <div className="flex justify-between items-center">
                        <span className="text-[#666]">Último segmento:</span>
                        <span className="font-mono text-white font-bold">
                          {(euclideanDistance(polygonPoints[polygonPoints.length - 2], polygonPoints[polygonPoints.length - 1]) / scale).toFixed(2)} m
                        </span>
                      </div>
                    )}
                    {scale > 0 && (
                      <div className="flex justify-between items-center text-gray-300">
                        <span className="text-[#666]">Perímetro trazado:</span>
                        <span className="font-mono text-emerald-400 font-bold">
                          {(() => {
                            let dist = 0;
                            for (let i = 0; i < polygonPoints.length - 1; i++) {
                              dist += euclideanDistance(polygonPoints[i], polygonPoints[i+1]);
                            }
                            return (dist / scale).toFixed(2);
                          })()} m
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Point Edit Actions (Undo last, Reset) */}
                {polygonPoints.length > 0 && (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => {
                        setPolygonPoints(prev => prev.slice(0, -1));
                        addLog('info', 'Último punto eliminado.');
                      }}
                      className="py-1.5 bg-[#1b1c1e] hover:bg-[#2a2c30] text-gray-300 border border-[#2e3035] rounded text-[10px] font-bold transition flex items-center justify-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3 text-[#fbbf24]" />
                      Deshacer Pt
                    </button>
                    <button
                      onClick={() => {
                        setPolygonPoints([]);
                        clearActiveSelection();
                        addLog('info', 'Perímetro reiniciado.');
                      }}
                      className="py-1.5 bg-[#261416]/50 hover:bg-[#3b1216] border border-rose-500/10 hover:border-rose-500/30 text-rose-450 rounded text-[10px] font-bold transition"
                    >
                      Reiniciar
                    </button>
                  </div>
                )}

                {polygonPoints.length >= 3 ? (
                  <button
                    onClick={() => applyManualPolygon('REPLACE')}
                    className="w-full py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold uppercase tracking-wide transition flex items-center justify-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" /> Cerrar y medir
                  </button>
                ) : (
                  <p className="text-[10px] text-[#666] leading-snug">
                    Haz clic en cada esquina. Vuelve al punto <b className="text-emerald-400">#1</b> para cerrar.
                  </p>
                )}
              </div>
            </section>
          )}

          {/* SCALE + FIXED PARAMETERS (read-only, sensible defaults) */}
          <section className="space-y-2 shrink-0">
            <label className="text-[10px] text-emerald-500 uppercase font-extrabold tracking-wider block">
              Ajustes
            </label>

            <div className="bg-[#141414] border border-[#262626] rounded-lg p-3 grid grid-cols-2 gap-y-2 gap-x-3 text-[11px]">
              <span className="text-[#888]">Escala</span>
              <span className="font-mono text-white font-bold text-right">{scale.toFixed(1)} px/m</span>

              <span className="text-[#888]">Snapping</span>
              <span className="font-mono text-emerald-400 font-bold text-right">Activado</span>

              <span className="text-[#888]">Tolerancia</span>
              <span className="font-mono text-[#bbb] text-right">{tolerance} px</span>

              <span className="text-[#888]">Muestras</span>
              <span className="font-mono text-[#bbb] text-right">{simRate} pts/f</span>
            </div>
          </section>

          {/* ACTIVE MONTE CARLO CONTROLS (IF COMPUTATION STARTED) */}
          {currentMaskBBoxRef.current && (
            <section className="space-y-2 shrink-0">
              <label className="text-[10px] text-emerald-500 uppercase font-extrabold tracking-wider block">
                Medición
              </label>

              <div className="bg-[#141414] border border-emerald-500/20 rounded-lg p-3 space-y-3">
                {/* Simulated Area Result Display */}
                <div className="bg-[#0c0c0c] border border-[#262626] p-3 rounded-lg text-center">
                  <p className="text-4xl font-mono font-black text-emerald-500 tracking-tighter leading-none">
                    {simEstimatedArea.toFixed(2)}
                    <span className="text-sm font-normal text-[#666] ml-1 font-sans">m²</span>
                  </p>
                  <div className="flex items-center justify-center gap-1 mt-2 text-[10px] text-[#777]">
                    <span>± {calculateMargin().toFixed(2)}%</span>
                    {simPointsTotal > 0 && <span className="text-[#444]">· {simPointsTotal.toLocaleString()} pts</span>}
                  </div>
                </div>

                {/* Simulation control toggling */}
                <div className="space-y-2">
                  <div className="flex gap-2">
                    <button
                      onClick={() => {
                        setIsSimulating(!isSimulating);
                        addLog('info', isSimulating ? 'Simulación pausada.' : 'Disparando simulación de Montecarlo...');
                      }}
                      className={`flex-1 py-2 rounded text-xs font-bold transition-all uppercase tracking-wide flex items-center justify-center gap-1.5 shadow-md ${isSimulating ? 'bg-amber-600 hover:bg-amber-500 text-white' : 'bg-emerald-600 hover:bg-emerald-500 text-white'}`}
                    >
                      {isSimulating ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                      {isSimulating ? 'Pausar' : 'Disparar'}
                    </button>
                    <button
                      onClick={() => {
                        simPointsTotalRef.current = 0;
                        simPointsInsideRef.current = 0;
                        setSimPointsTotal(0);
                        setSimPointsInside(0);
                        setSimEstimatedArea(0);
                        setSimCompleted(false);
                        setIsSimulating(false);
                        // Clear simulation Canvas pixels
                        const sC = simPointsCanvasRef.current;
                        if (sC) sC.getContext('2d')?.clearRect(0, 0, sC.width, sC.height);
                        addLog('info', 'Puntos de simulación actuales borrados.');
                      }}
                      className="p-2 bg-[#261416]/50 hover:bg-[#331518] border border-rose-500/20 text-rose-400 rounded transition"
                      title="Reiniciar Simulación"
                    >
                      <RotateCcw className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Save Result Panel */}
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={customRoomName}
                      onChange={(e) => setCustomRoomName(e.target.value)}
                      className="w-full bg-[#0a0a0a] border border-[#262626] rounded-lg px-3 py-2 text-sm text-white outline-none focus:border-emerald-500/50 text-center font-semibold"
                      placeholder="Nombre del área"
                    />
                    <button
                      onClick={handleSaveMeasuredArea}
                      disabled={simPointsTotal < 100}
                      className="w-full py-2 bg-[#141414] hover:bg-[#202020] text-emerald-400 rounded-lg border border-[#262626] text-[11px] uppercase tracking-wider font-bold transition disabled:opacity-40 disabled:pointer-events-none flex items-center justify-center gap-1.5"
                    >
                      <Save className="w-3.5 h-3.5" /> Guardar
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* LIST OF SAVED ROOM AREAS */}
          <section className="space-y-2 flex-1 min-h-0 flex flex-col">
            <div className="flex items-center justify-between shrink-0">
              <label className="text-[10px] text-[#666] uppercase font-extrabold tracking-wider block">
                Áreas guardadas
              </label>
              <span className="font-mono text-[9px] text-[#555]">{savedAreas.length}</span>
            </div>

            {savedAreas.length > 0 ? (
              <div className="space-y-1.5 overflow-y-auto pr-1 flex-1 min-h-0">
                {savedAreas.map((area) => (
                  <div
                    key={area.id}
                    onMouseEnter={() => setHoveredSavedAreaId(area.id)}
                    onMouseLeave={() => setHoveredSavedAreaId(null)}
                    className="flex items-center justify-between bg-[#141414] p-2 rounded-lg border border-[#262626] hover:border-emerald-500/30 transition group text-white"
                  >
                    <div className="flex items-center gap-2 overflow-hidden">
                      <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: area.color.replace('0.25', '1.0') }} />
                      <p className="text-[12px] font-semibold text-[#e0e0e0] truncate max-w-[120px]">{area.name}</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[13px] font-mono font-bold text-emerald-400">{area.estimatedArea.toFixed(2)} m²</span>
                      <button
                        onClick={() => {
                          setSavedAreas(prev => prev.filter(a => a.id !== area.id));
                          addLog('warn', `Se borró: "${area.name}".`);
                        }}
                        className="p-1 text-gray-600 hover:text-rose-500 transition"
                        title="Eliminar"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-4 border border-dashed border-[#262626] rounded-lg bg-[#141414]/30 text-center flex-1 flex flex-col items-center justify-center min-h-0">
                <p className="text-[11px] text-[#555] leading-snug">Aún no hay áreas.<br/>Dibuja una para empezar.</p>
              </div>
            )}
          </section>
        </aside>

        {/* --- CENTRAL INTERACTIVE CANVAS STAGE --- */}
        <section
          id="canvas-stage"
          className="flex-1 overflow-hidden relative flex flex-col bg-[#0f0f0f]"
          onDragOver={(e) => { e.preventDefault(); if (!isDragging) setIsDragging(true); }}
          onDragLeave={(e) => { e.preventDefault(); setIsDragging(false); }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer.files && e.dataTransfer.files.length) processFiles(e.dataTransfer.files);
          }}
        >

          {/* Radial visual Grid overlay */}
          <div className="absolute inset-0 pointer-events-none" style={{ backgroundImage: 'radial-gradient(#1a1a1a 1px, transparent 1px)', backgroundSize: '40px 40px' }} />

          {/* EMPTY STATE / DROPZONE (no document loaded) */}
          {!activeDocId && (
            <div className="absolute inset-0 z-30 flex items-center justify-center p-8">
              <label className={`w-full max-w-md cursor-pointer rounded-2xl border-2 border-dashed transition-all flex flex-col items-center justify-center text-center px-8 py-16 ${isDragging ? 'border-emerald-500 bg-emerald-500/5' : 'border-[#2a2a2a] hover:border-emerald-500/50 bg-[#0a0a0a]/50'}`}>
                <Upload className={`w-12 h-12 mb-4 ${isDragging ? 'text-emerald-400' : 'text-[#555]'}`} />
                <p className="text-lg font-semibold text-white mb-1">Arrastra tus planos aquí</p>
                <p className="text-sm text-[#777]">o haz clic para subir · PDF, PNG o JPG · varios a la vez</p>
                <input
                  type="file"
                  accept=".pdf, image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files && e.target.files.length) {
                      processFiles(e.target.files);
                      e.target.value = '';
                    }
                  }}
                />
              </label>
            </div>
          )}

          {/* DRAG OVERLAY (when a document is already loaded) */}
          {activeDocId && isDragging && (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/70 backdrop-blur-sm pointer-events-none">
              <div className="flex flex-col items-center text-emerald-400">
                <Upload className="w-12 h-12 mb-3" />
                <p className="text-lg font-semibold">Suelta para añadir el plano</p>
              </div>
            </div>
          )}

          {/* STAGE HEADER BAR */}
          {activeDocId && (
          <div className="absolute top-4 left-4 right-4 flex items-center justify-end z-20 pointer-events-none">

            {/* MANDATORY CALIBRATION BANNER OR SCALE STATUS */}
            {!isScaleConfigured ? (
              <div className="bg-amber-955/45 hover:bg-amber-950/60 backdrop-blur-md border border-amber-500/30 px-3 py-1.5 rounded shadow-2xl pointer-events-auto text-[10.5px] flex items-center gap-3 max-w-sm ml-auto select-none transition-all">
                <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0" />
                <div className="text-gray-200">
                  <span className="font-bold text-amber-400">Escala no calibrada.</span> Marque una cota o largo en el plano para iniciar.
                </div>
                <button
                  onClick={() => {
                    setActiveMode('CALIBRATE');
                    setCalibPoints([]);
                  }}
                  className="bg-amber-500 hover:bg-amber-600 text-black font-extrabold px-2 py-0.5 rounded text-[9.5px] tracking-tight transition"
                >
                  CALIBRAR
                </button>
              </div>
            ) : (
              /* STATUS DIALOG BOX */
              <div className="bg-[#141414]/95 border border-[#262626] py-1.5 px-3 rounded shadow-2xl text-[10px] font-mono flex items-center gap-2 pointer-events-auto">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shadow-[0_0_6px_rgba(16,185,129,0.7)]" />
                <span className="text-[#666] uppercase tracking-tight">Escala:</span>
                <span className="text-white font-bold">{scale.toFixed(1)} px/m</span>
                {fileName && (
                  <>
                    <div className="h-3 w-px bg-[#262626] mx-1" />
                    <span className="text-[#888] truncate max-w-[125px]">{fileName}</span>
                  </>
                )}
              </div>
            )}
          </div>
          )}

          {/* ACTIVE CANVAS FRAME */}
          <div className="flex-1 relative cursor-crosshair">
            <canvas
              ref={mainCanvasRef}
              onMouseDown={handleCanvasMouseDown}
              onMouseMove={handleCanvasMouseMove}
              onMouseUp={handleCanvasMouseUp}
              onMouseLeave={handleCanvasMouseUp}
              onWheel={handleCanvasWheel}
              onContextMenu={(e) => e.preventDefault()}
              className="absolute inset-0 w-full h-full z-10"
            />
            
            {/* INSTRUCTIONS FLOATING TOOLTIP (minimal) */}
            {activeDocId && (
              <div className="absolute bottom-4 left-4 bg-[#0a0a0a]/85 backdrop-blur-md border border-[#262626] px-3 py-2 rounded-lg text-[11px] text-[#777] pointer-events-none shadow-xl z-20 flex items-center gap-3">
                <span><b className="text-[#bbb]">Zoom</b> rueda</span>
                <span className="w-px h-3 bg-[#2a2a2a]" />
                <span><b className="text-[#bbb]">Mover</b> clic der.</span>
              </div>
            )}
          </div>
        </section>

      </div>

      {/* --- MANUAL CALIBRATION INPUT MODAL --- */}
      {showCalibDialog && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 animate-fade-in">
          <div className="bg-[#141414] border border-[#262626] rounded p-5 w-80 max-w-full shadow-2xl space-y-4">
            <div className="flex items-center gap-2 text-emerald-500">
              <Compass className="w-4 h-4" />
              <h3 className="font-bold text-white text-sm font-mono uppercase tracking-tight">Calibrar Escala</h3>
            </div>
            
            <p className="text-[11px] text-[#888] leading-normal font-sans">
              Ha trazado un segmento en el plano. Introduzca la longitud real (en metros) de dicho segmento:
            </p>

            <div className="flex items-center gap-3">
              <label className="text-xs text-[#888] font-bold font-mono">DISTANCIA REAL:</label>
              <div className="flex items-center bg-black border border-[#262626] rounded px-2 py-1 max-w-[120px]">
                <input 
                  type="text" 
                  value={calibDistanceInput} 
                  onChange={(e) => setCalibDistanceInput(e.target.value)} 
                  className="bg-transparent text-white font-mono text-xs w-full text-right outline-none" 
                  placeholder="3.00"
                />
                <span className="text-[#666] text-xs ml-1">m</span>
              </div>
            </div>

            <div className="flex gap-2">
              <button
                onClick={handleSaveManualCalibration}
                className="flex-1 py-1.5 bg-[#262626] hover:bg-[#333] text-emerald-500 text-xs font-bold font-mono rounded border border-[#262626] transition uppercase tracking-wider"
              >
                Confirmar
              </button>
              <button
                onClick={() => {
                  setCalibPoints([]);
                  setShowCalibDialog(false);
                }}
                className="py-1.5 px-3 hover:bg-[#1a1a1a] text-[#666] text-xs font-bold font-mono rounded transition uppercase tracking-wider"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* --- FILE LOADER ACCENT BACKGROUND OVERLAY --- */}
      {isProcessing && (
        <div className="fixed inset-0 bg-black/95 backdrop-blur-sm flex items-center justify-center z-50">
          <div className="text-center space-y-4 bg-[#141414] border border-[#262626] p-6 rounded max-w-sm w-full mx-4 shadow-2xl">
            <div className="w-10 h-10 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto" />
            <div>
              <p className="font-bold text-white text-sm font-mono uppercase tracking-wider text-emerald-500">Procesando Plano...</p>
              <p className="text-[11px] text-[#666] font-mono mt-1">{processingStatus}</p>
            </div>
            {ocrProgress > 0 && (
              <div className="w-full bg-[#050505] rounded h-1 overflow-hidden border border-[#262626]">
                <div className="bg-emerald-500 h-full transition-[#262626] duration-300" style={{ width: `${ocrProgress}%` }} />
              </div>
            )}
          </div>
        </div>
      )}

    </div>
  );
}
