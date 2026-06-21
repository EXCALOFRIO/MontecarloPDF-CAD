# Planímetro Montecarlo

Herramienta web para **medir áreas en planos** (PDF o imágenes) directamente en el navegador.

Cargas un plano, calibras la escala marcando una distancia conocida, dibujas el contorno de una zona y una **simulación de Montecarlo** estima su superficie en m² con su margen de error.

## Características

- 📄 Carga de planos en **PDF** o imagen (PNG/JPG).
- 📐 **Calibración de escala** marcando dos puntos de una cota conocida.
- 🧲 **Snapping** automático a esquinas y líneas del plano.
- ✏️ Dibujo de áreas por **vértices** (polígono).
- 🎲 Medición por **simulación de Montecarlo** (150.000 puntos) con margen de error.
- 🗂️ Registro de varias zonas con su superficie.

Todo el procesamiento ocurre **en el navegador**. No se envían datos a ningún servidor.

## Requisitos

- [Node.js](https://nodejs.org/) 18 o superior.

## Uso en local

```bash
npm install
npm run dev
```

Abre la URL que indica la consola (por defecto `http://localhost:3000`).

## Otros comandos

```bash
npm run build     # genera la versión de producción en dist/
npm run preview   # sirve la build de producción
npm run lint      # comprobación de tipos con TypeScript
```

## Cómo se usa

1. **Cargar Plano** (o pulsa *Demo* para probar con un patrón de 25 m²).
2. En modo **Calibrar**, marca dos puntos de una distancia conocida e introduce su medida real.
3. En modo **Dibujar Áreas**, haz clic en cada esquina de la zona y vuelve al primer punto para cerrarla.
4. Pulsa **Disparar** para lanzar la simulación y obtener el área estimada.
5. Ponle nombre y pulsa **Guardar**.

## Tecnología

React + TypeScript + Vite + Tailwind CSS. PDF.js para los PDF y Tesseract.js para el OCR (se cargan desde CDN).
