import { transliterateToAscii } from "./sanitize.ts";
import type { VtCell, VtSnapshot } from "./vt100.ts";

export interface TuiRow {
  readonly rowNum: number;
  readonly text: string;
  readonly rawKey: string;
  readonly tokens: readonly string[];
  readonly selected: boolean;
  readonly severity: "none" | "alert" | "warn";
  readonly hasCursor: boolean;
  readonly cursorCol: number;
}

export interface TuiPane {
  readonly id: number;
  readonly title: string;
  readonly rows: readonly TuiRow[];
}

export interface ExtractedTuiFrame {
  readonly cols: number;
  readonly rows: number;
  readonly cursorRow: number;
  readonly cursorCol: number;
  readonly cursorVisible: boolean;
  readonly panes: readonly TuiPane[];
  readonly selected: {
    readonly paneId: number;
    readonly rowNum: number;
    readonly text: string;
  } | null;
  readonly alerts: readonly {
    readonly paneId: number;
    readonly rowNum: number;
    readonly severity: "alert" | "warn";
    readonly text: string;
  }[];
  readonly keysBar: string | null;
  readonly rawGridLines: readonly string[];
}

function isBrailleCode(code: number): boolean {
  return code >= 0x2800 && code <= 0x28ff;
}

function isBlockElementCode(code: number): boolean {
  return code >= 0x2581 && code <= 0x259f;
}

function isVerticalBorderChar(ch: string): boolean {
  return ch === "\u2502" || ch === "\u2503" || ch === "\u2551";
}

function isHorizontalBorderChar(ch: string): boolean {
  return (
    ch === "\u2500" ||
    ch === "\u2501" ||
    ch === "\u2550" ||
    ch === "\u250c" ||
    ch === "\u2510" ||
    ch === "\u2514" ||
    ch === "\u2518" ||
    ch === "\u251c" ||
    ch === "\u2524" ||
    ch === "\u252c" ||
    ch === "\u2534" ||
    ch === "\u253c" ||
    ch === "\u256d" ||
    ch === "\u256e" ||
    ch === "\u256f" ||
    ch === "\u2570"
  );
}

function renderCellsToAscii(cells: readonly VtCell[]): {
  readonly text: string;
  readonly isPureChart: boolean;
  readonly chartWidth: number;
} {
  let nonSpace = 0;
  let chartCount = 0;
  const parts: string[] = [];
  let i = 0;
  while (i < cells.length) {
    const cell = cells[i];
    const ch = cell?.ch ?? " ";
    const cp = ch.codePointAt(0) ?? 32;
    if (isBrailleCode(cp) || isBlockElementCode(cp)) {
      let j = i;
      while (j < cells.length) {
        const c2 = (cells[j]?.ch ?? " ").codePointAt(0) ?? 32;
        if (!isBrailleCode(c2) && !isBlockElementCode(c2)) break;
        j++;
      }
      const runLen = j - i;
      nonSpace += runLen;
      chartCount += runLen;
      if (isBrailleCode(cp)) {
        parts.push(runLen >= 4 ? `[chart ${runLen}c]` : "#".repeat(runLen));
      } else {
        parts.push(runLen >= 4 ? `[bar ${runLen}c]` : "|".repeat(runLen));
      }
      i = j;
      continue;
    }
    if (ch !== " ") nonSpace++;
    parts.push(ch);
    i++;
  }
  const ascii = transliterateToAscii(parts.join("")).replace(/[ \t]+$/g, "");
  const trimmed = ascii.trim();
  const isPureChart = nonSpace > 0 && chartCount / nonSpace >= 0.7 && trimmed.length > 0;
  return { text: trimmed, isPureChart, chartWidth: chartCount };
}

function detectModeBg(grid: readonly (readonly VtCell[])[]): number {
  const counts = new Map<number, number>();
  for (let r = 1; r < grid.length; r++) {
    const row = grid[r];
    if (row === undefined) continue;
    for (const cell of row) {
      if (cell.ch === " " && !cell.hasBg) continue;
      const id = cell.hasBg ? cell.bgId : 0;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  let bestId = 0;
  let bestCount = -1;
  for (const [id, count] of counts) {
    if (count > bestCount) {
      bestCount = count;
      bestId = id;
    }
  }
  return bestId;
}

function classifySliceRow(
  slice: readonly VtCell[],
  rowIdx: number,
  modeBg: number,
  cursorRow: number,
  cursorCol: number,
  colOffset: number,
  cursorVisible: boolean,
): {
  readonly text: string;
  readonly selected: boolean;
  readonly severity: "none" | "alert" | "warn";
  readonly hasCursor: boolean;
  readonly localCursorCol: number;
  readonly isBorderOnly: boolean;
  readonly borderTitle: string | null;
  readonly isPureChart: boolean;
  readonly chartWidth: number;
} {
  let borderChars = 0;
  let nonSpace = 0;
  let reverseCount = 0;
  let distinctBgCount = 0;
  let severity: "none" | "alert" | "warn" = "none";

  for (const cell of slice) {
    if (cell.ch !== " ") {
      nonSpace++;
      if (isHorizontalBorderChar(cell.ch) || isVerticalBorderChar(cell.ch)) {
        borderChars++;
      }
    }
    if (cell.reverse) reverseCount++;
    if (cell.hasBg && cell.bgId !== modeBg && (cell.ch !== " " || cell.bgId > 0)) {
      distinctBgCount++;
    }
    if (cell.ch !== " ") {
      if (cell.fgSeverity === "alert") severity = "alert";
      else if (cell.fgSeverity === "warn" && severity === "none") severity = "warn";
    }
  }

  const rendered = renderCellsToAscii(slice);
  const isBorderOnly = nonSpace > 0 && borderChars / nonSpace >= 0.7;
  let borderTitle: string | null = null;
  if (isBorderOnly || (borderChars >= 4 && rendered.text.length > 0)) {
    const cleaned = rendered.text
      .replace(/^[-+|=\s]+|[-+|=\s]+$/g, "")
      .replace(/-{3,}/g, " ")
      .trim();
    if (cleaned.length > 0 && cleaned.length <= 40 && isBorderOnly) {
      borderTitle = cleaned;
    } else if (isBorderOnly) {
      borderTitle = "";
    }
  }

  const selRatio = Math.max(reverseCount, rowIdx > 0 ? distinctBgCount : 0);
  const selected =
    !isBorderOnly &&
    nonSpace > 0 &&
    (reverseCount >= Math.max(3, nonSpace * 0.4) ||
      (rowIdx > 0 && distinctBgCount >= Math.max(6, slice.length * 0.35)));
  void selRatio;

  const localCursorCol = cursorCol - colOffset;
  const hasCursor =
    cursorVisible && rowIdx === cursorRow && localCursorCol >= 0 && localCursorCol < slice.length;

  return {
    text: rendered.text,
    selected,
    severity,
    hasCursor,
    localCursorCol,
    isBorderOnly,
    borderTitle,
    isPureChart: rendered.isPureChart,
    chartWidth: rendered.chartWidth,
  };
}

function isHotkeyBarText(text: string): boolean {
  if (text.length < 6) return false;
  if (/F1\s*Help|F10\s*Quit|F6\s*Sort/i.test(text)) return true;
  if (/(?:^|\s)[q?/]:\s*[A-Za-z]{3,}/.test(text) && text.split(/\s+/).length >= 3) return true;
  if (/Enter:\s*[A-Za-z]+/.test(text) && /(Esc|Quit|Help|Back|Filter)/i.test(text)) return true;
  return false;
}

function findVerticalSplits(grid: readonly (readonly VtCell[])[], cols: number): readonly number[] {
  const minRows = Math.max(4, Math.floor(grid.length * 0.4));
  const splitCols: number[] = [];
  for (let c = 2; c < cols - 2; c++) {
    let count = 0;
    for (const row of grid) {
      if (isVerticalBorderChar(row[c]?.ch ?? "")) count++;
    }
    if (count >= minRows) {
      const prev = splitCols[splitCols.length - 1];
      if (prev === undefined || c - prev >= 8) {
        splitCols.push(c);
      }
    }
  }
  return splitCols;
}

function extractRowKey(text: string): { readonly key: string; readonly tokens: readonly string[] } {
  const clean = text.replace(/^\[\*\]\s*|\[!\]\s*|\[~\]\s*/g, "").trim();
  const tokens = clean.length === 0 ? [] : clean.split(/\s+/);
  const rawFirst = tokens[0] ?? "";
  const second = tokens[1] ?? "";
  const key =
    rawFirst.length > 0 && rawFirst.length <= 24
      ? second.length > 0 && /^\d+$/.test(rawFirst) && second.length <= 16 && !/^\d/.test(second)
        ? `${rawFirst}:${second}`
        : rawFirst
      : clean.slice(0, 24);
  return { key, tokens };
}

export function extractTuiFrame(snap: VtSnapshot): ExtractedTuiFrame {
  const modeBg = detectModeBg(snap.grid);
  const rawGridLines: string[] = [];
  for (let r = 0; r < snap.rows; r++) {
    const row = snap.grid[r] ?? [];
    const info = classifySliceRow(
      row,
      r,
      modeBg,
      snap.cursorRow,
      snap.cursorCol,
      0,
      snap.cursorVisible,
    );
    const prefix = info.selected
      ? "[*] "
      : info.severity === "alert"
        ? "[!] "
        : info.severity === "warn"
          ? "[~] "
          : "";
    rawGridLines.push(`${prefix}${info.text}`);
  }

  // Extract hotkey bar from bottom 2 non-empty lines if present
  let keysBar: string | null = null;
  const excludedRows = new Set<number>();
  for (let r = snap.rows - 1; r >= Math.max(0, snap.rows - 3); r--) {
    const t = (rawGridLines[r] ?? "").replace(/^\[\*\]\s*|\[!\]\s*|\[~\]\s*/g, "").trim();
    if (t.length === 0) continue;
    if (isHotkeyBarText(t)) {
      keysBar = t;
      excludedRows.add(r);
      break;
    }
  }

  const vSplits = findVerticalSplits(snap.grid, snap.cols);
  const colRanges: { readonly start: number; readonly end: number }[] = [];
  let curStart = 0;
  for (const s of vSplits) {
    if (s > curStart + 2) colRanges.push({ start: curStart, end: s });
    curStart = s + 1;
  }
  if (snap.cols > curStart + 2) colRanges.push({ start: curStart, end: snap.cols });

  const panes: TuiPane[] = [];
  let selected: ExtractedTuiFrame["selected"] = null;
  let fallbackHeaderSelected: ExtractedTuiFrame["selected"] = null;
  const alerts: {
    readonly paneId: number;
    readonly rowNum: number;
    readonly severity: "alert" | "warn";
    readonly text: string;
  }[] = [];

  let nextPaneId = 1;
  for (const range of colRanges) {
    let activeTitle = colRanges.length > 1 ? `PANE_${nextPaneId}` : "MAIN";
    let activeRows: TuiRow[] = [];
    let chartRunRows = 0;
    let chartRunWidth = 0;
    let chartStartRow = 1;

    const flushChart = (): void => {
      if (chartRunRows > 0) {
        const tag = `[chart ${chartRunWidth}x${chartRunRows}]`;
        activeRows.push({
          rowNum: chartStartRow,
          text: tag,
          rawKey: `chart:${chartStartRow}`,
          tokens: [tag],
          selected: false,
          severity: "none",
          hasCursor: false,
          cursorCol: 0,
        });
        chartRunRows = 0;
        chartRunWidth = 0;
      }
    };

    const flushPane = (newTitle?: string): void => {
      flushChart();
      if (activeRows.length > 0) {
        panes.push({ id: nextPaneId++, title: activeTitle, rows: activeRows });
        activeRows = [];
      }
      if (newTitle !== undefined && newTitle.length > 0) {
        activeTitle = newTitle;
      }
    };

    for (let r = 0; r < snap.rows; r++) {
      if (excludedRows.has(r)) continue;
      const slice = (snap.grid[r] ?? []).slice(range.start, range.end);
      const info = classifySliceRow(
        slice,
        r,
        modeBg,
        snap.cursorRow,
        snap.cursorCol,
        range.start,
        snap.cursorVisible,
      );
      if (info.isBorderOnly) {
        if (info.borderTitle !== null && info.borderTitle.length > 0) {
          flushPane(info.borderTitle);
        } else {
          flushChart();
        }
        continue;
      }
      if (info.text.length === 0) {
        flushChart();
        continue;
      }
      if (info.isPureChart) {
        if (chartRunRows === 0) chartStartRow = r + 1;
        chartRunRows++;
        chartRunWidth = Math.max(chartRunWidth, info.chartWidth);
        continue;
      }
      flushChart();

      const cleanedText = info.text.replace(/^\|+\s*|\s*\|+$/g, "").trim();
      if (cleanedText.length === 0) continue;
      const { key, tokens } = extractRowKey(cleanedText);
      const tuiRow: TuiRow = {
        rowNum: r + 1,
        text: cleanedText,
        rawKey: `${key}#${r + 1}`,
        tokens,
        selected: info.selected,
        severity: info.severity,
        hasCursor: info.hasCursor,
        cursorCol: Math.max(0, info.localCursorCol),
      };
      activeRows.push(tuiRow);
      if (info.selected) {
        if (tuiRow.rowNum > 1 && selected === null) {
          selected = { paneId: nextPaneId, rowNum: tuiRow.rowNum, text: cleanedText };
        } else if (tuiRow.rowNum === 1 && fallbackHeaderSelected === null) {
          fallbackHeaderSelected = { paneId: nextPaneId, rowNum: tuiRow.rowNum, text: cleanedText };
        }
      }
      if (info.severity !== "none") {
        alerts.push({
          paneId: nextPaneId,
          rowNum: tuiRow.rowNum,
          severity: info.severity,
          text: cleanedText,
        });
      }
    }
    flushPane();
  }

  return {
    cols: snap.cols,
    rows: snap.rows,
    cursorRow: snap.cursorRow + 1,
    cursorCol: snap.cursorCol + 1,
    cursorVisible: snap.cursorVisible,
    panes,
    selected: selected ?? fallbackHeaderSelected,
    alerts,
    keysBar,
    rawGridLines,
  };
}
