export type SeverityClass = "none" | "alert" | "warn" | "ok" | "accent";

export interface VtCell {
  ch: string;
  reverse: boolean;
  bold: boolean;
  dim: boolean;
  underline: boolean;
  fgSeverity: SeverityClass;
  hasBg: boolean;
  bgId: number;
}

export interface VtSnapshot {
  readonly cols: number;
  readonly rows: number;
  readonly cursorRow: number;
  readonly cursorCol: number;
  readonly cursorVisible: boolean;
  readonly altScreen: boolean;
  readonly tuiActive: boolean;
  readonly appCursorKeys: boolean;
  readonly grid: readonly (readonly VtCell[])[];
}

export interface PenState {
  reverse: boolean;
  bold: boolean;
  dim: boolean;
  underline: boolean;
  fgSeverity: SeverityClass;
  hasBg: boolean;
  bgId: number;
}

export const DEC_LINE_MAP: Readonly<Record<string, string>> = {
  j: "\u2518",
  k: "\u2510",
  l: "\u250c",
  m: "\u2514",
  n: "\u253c",
  q: "\u2500",
  t: "\u251c",
  u: "\u2524",
  v: "\u2534",
  w: "\u252c",
  x: "\u2502",
};

export function blankCell(): VtCell {
  return {
    ch: " ",
    reverse: false,
    bold: false,
    dim: false,
    underline: false,
    fgSeverity: "none",
    hasBg: false,
    bgId: 0,
  };
}

export function makeBlankRow(cols: number): VtCell[] {
  return Array.from({ length: cols }, () => blankCell());
}

export function makeBlankGrid(cols: number, rows: number): VtCell[][] {
  return Array.from({ length: rows }, () => makeBlankRow(cols));
}

export function defaultPen(): PenState {
  return {
    reverse: false,
    bold: false,
    dim: false,
    underline: false,
    fgSeverity: "none",
    hasBg: false,
    bgId: 0,
  };
}

function classify256Color(idx: number): SeverityClass {
  if (idx === 1 || idx === 9 || idx === 124 || idx === 160 || idx === 196) return "alert";
  if (idx === 3 || idx === 11 || idx === 178 || idx === 208 || idx === 214 || idx === 220) {
    return "warn";
  }
  if (idx === 2 || idx === 10 || idx === 34 || idx === 46) return "ok";
  return "accent";
}

function classifyRgb(r: number, g: number, b: number): SeverityClass {
  if (r > 180 && g < 100 && b < 100) return "alert";
  if (r > 180 && g > 130 && b < 100) return "warn";
  if (g > 170 && r < 110 && b < 110) return "ok";
  return "none";
}

export function applySgrToPen(pen: PenState, params: readonly number[]): PenState {
  let cur = pen;
  const list = params.length === 0 ? [0] : params;
  for (let i = 0; i < list.length; i++) {
    const p = list[i] ?? 0;
    if (p === 0) cur = defaultPen();
    else if (p === 1) cur.bold = true;
    else if (p === 2) cur.dim = true;
    else if (p === 4) cur.underline = true;
    else if (p === 7) cur.reverse = true;
    else if (p === 22) {
      cur.bold = false;
      cur.dim = false;
    } else if (p === 24) cur.underline = false;
    else if (p === 27) cur.reverse = false;
    else if (p === 31 || p === 91) cur.fgSeverity = "alert";
    else if (p === 33 || p === 93) cur.fgSeverity = "warn";
    else if (p === 32 || p === 92) cur.fgSeverity = "ok";
    else if (p === 34 || p === 35 || p === 36 || p === 94 || p === 95 || p === 96) {
      cur.fgSeverity = "accent";
    } else if (p === 37 || p === 97 || p === 30 || p === 90 || p === 39) cur.fgSeverity = "none";
    else if (p === 49) {
      cur.hasBg = false;
      cur.bgId = 0;
    } else if ((p >= 40 && p <= 47) || (p >= 100 && p <= 107)) {
      cur.hasBg = p !== 40;
      cur.bgId = p;
    } else if (p === 38) {
      const mode = list[i + 1];
      if (mode === 5) {
        cur.fgSeverity = classify256Color(list[i + 2] ?? 0);
        i += 2;
      } else if (mode === 2) {
        cur.fgSeverity = classifyRgb(list[i + 2] ?? 0, list[i + 3] ?? 0, list[i + 4] ?? 0);
        i += 4;
      }
    } else if (p === 48) {
      const mode = list[i + 1];
      if (mode === 5) {
        const idx = list[i + 2] ?? 0;
        cur.hasBg = idx !== 0 && idx !== 16 && idx !== 232 && idx !== 233;
        cur.bgId = 1000 + idx;
        i += 2;
      } else if (mode === 2) {
        const r = list[i + 2] ?? 0;
        const g = list[i + 3] ?? 0;
        const b = list[i + 4] ?? 0;
        cur.hasBg = r + g + b > 30;
        cur.bgId = 10_000 + ((r >> 4) << 8) + ((g >> 4) << 4) + (b >> 4);
        i += 4;
      }
    }
  }
  return cur;
}
