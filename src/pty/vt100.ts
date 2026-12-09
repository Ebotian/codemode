import {
  applySgrToPen,
  blankCell,
  DEC_LINE_MAP,
  defaultPen,
  makeBlankGrid,
  makeBlankRow,
  type PenState,
  type VtCell,
  type VtSnapshot,
} from "./vt100-cells.ts";

export type { SeverityClass, VtCell, VtSnapshot } from "./vt100-cells.ts";

export class Vt100Screen {
  private cols: number;
  private rows: number;
  private mainGrid: VtCell[][];
  private altGrid: VtCell[][];
  private altActive = false;
  private cursorRow = 0;
  private cursorCol = 0;
  private savedRow = 0;
  private savedCol = 0;
  private cursorVisible = true;
  private autoWrap = true;
  private appCursorKeys = false;
  private lineDrawingG0 = false;
  private scrollTop = 0;
  private scrollBottom: number;
  private pen: PenState = defaultPen();
  private lastChar = " ";
  private syncEndCount = 0;
  private sawCup = false;
  private sawEdOrHide = false;
  private pending = "";

  constructor(cols = 120, rows = 36) {
    this.cols = Math.max(20, cols);
    this.rows = Math.max(10, rows);
    this.scrollBottom = this.rows - 1;
    this.mainGrid = makeBlankGrid(this.cols, this.rows);
    this.altGrid = makeBlankGrid(this.cols, this.rows);
  }

  private grid(): VtCell[][] {
    return this.altActive ? this.altGrid : this.mainGrid;
  }

  private clampCursor(): void {
    this.cursorRow = Math.max(0, Math.min(this.rows - 1, this.cursorRow));
    this.cursorCol = Math.max(0, Math.min(this.cols - 1, this.cursorCol));
  }

  private scrollUp(lines = 1): void {
    const g = this.grid();
    const n = Math.max(1, Math.min(lines, this.scrollBottom - this.scrollTop + 1));
    for (let i = 0; i < n; i++) {
      g.splice(this.scrollTop, 1);
      g.splice(this.scrollBottom, 0, makeBlankRow(this.cols));
    }
  }

  private scrollDown(lines = 1): void {
    const g = this.grid();
    const n = Math.max(1, Math.min(lines, this.scrollBottom - this.scrollTop + 1));
    for (let i = 0; i < n; i++) {
      g.splice(this.scrollBottom, 1);
      g.splice(this.scrollTop, 0, makeBlankRow(this.cols));
    }
  }

  private putChar(rawCh: string): void {
    const ch = this.lineDrawingG0 ? (DEC_LINE_MAP[rawCh] ?? rawCh) : rawCh;
    if (this.cursorCol >= this.cols) {
      if (this.autoWrap) {
        this.cursorCol = 0;
        if (this.cursorRow >= this.scrollBottom) {
          this.scrollUp(1);
        } else {
          this.cursorRow++;
        }
      } else {
        this.cursorCol = this.cols - 1;
      }
    }
    this.clampCursor();
    const row = this.grid()[this.cursorRow];
    if (row !== undefined) {
      row[this.cursorCol] = {
        ch,
        reverse: this.pen.reverse,
        bold: this.pen.bold,
        dim: this.pen.dim,
        underline: this.pen.underline,
        fgSeverity: this.pen.fgSeverity,
        hasBg: this.pen.hasBg,
        bgId: this.pen.bgId,
      };
    }
    this.lastChar = ch;
    this.cursorCol++;
  }

  private handlePrivateMode(rawParams: string, enable: boolean): void {
    const nums = rawParams
      .slice(1)
      .split(";")
      .map((s) => Number(s));
    for (const m of nums) {
      if (m === 1) this.appCursorKeys = enable;
      else if (m === 7) this.autoWrap = enable;
      else if (m === 25) {
        this.cursorVisible = enable;
        if (!enable) this.sawEdOrHide = true;
      } else if (m === 47 || m === 1047 || m === 1049) {
        this.altActive = enable;
        if (enable) {
          this.altGrid = makeBlankGrid(this.cols, this.rows);
          this.cursorRow = 0;
          this.cursorCol = 0;
        }
      } else if (m === 2026 && !enable) {
        this.syncEndCount++;
      }
    }
  }

  private handleCsi(rawParams: string, finalByte: string): void {
    if (rawParams.startsWith("?")) {
      if (finalByte === "h" || finalByte === "l") {
        this.handlePrivateMode(rawParams, finalByte === "h");
      }
      return;
    }
    if (rawParams.startsWith(">") || rawParams.startsWith("=")) return;

    const clean = rawParams.replace(/:/g, ";");
    const nums = clean.length === 0 ? [] : clean.split(";").map((s) => (s === "" ? 0 : Number(s)));
    const p1 = nums[0] ?? 0;
    const p2 = nums[1] ?? 0;
    const n1 = Math.max(1, p1);
    const g = this.grid();

    if (finalByte === "m") {
      this.pen = applySgrToPen(this.pen, nums);
    } else if (finalByte === "H" || finalByte === "f") {
      this.sawCup = true;
      this.cursorRow = (p1 > 0 ? p1 : 1) - 1;
      this.cursorCol = (p2 > 0 ? p2 : 1) - 1;
      this.clampCursor();
    } else if (finalByte === "A") {
      this.cursorRow = Math.max(this.scrollTop, this.cursorRow - n1);
    } else if (finalByte === "B") {
      this.cursorRow = Math.min(this.scrollBottom, this.cursorRow + n1);
    } else if (finalByte === "C") {
      this.cursorCol = Math.min(this.cols - 1, this.cursorCol + n1);
    } else if (finalByte === "D") {
      this.cursorCol = Math.max(0, this.cursorCol - n1);
    } else if (finalByte === "E") {
      this.cursorRow = Math.min(this.scrollBottom, this.cursorRow + n1);
      this.cursorCol = 0;
    } else if (finalByte === "F") {
      this.cursorRow = Math.max(this.scrollTop, this.cursorRow - n1);
      this.cursorCol = 0;
    } else if (finalByte === "G") {
      this.cursorCol = Math.max(0, Math.min(this.cols - 1, n1 - 1));
    } else if (finalByte === "d") {
      this.cursorRow = Math.max(0, Math.min(this.rows - 1, n1 - 1));
    } else if (finalByte === "J") {
      this.sawEdOrHide = true;
      if (p1 === 2 || p1 === 3) {
        for (let r = 0; r < this.rows; r++) g[r] = makeBlankRow(this.cols);
      } else if (p1 === 0) {
        const cur = g[this.cursorRow];
        if (cur !== undefined) {
          for (let c = this.cursorCol; c < this.cols; c++) cur[c] = blankCell();
        }
        for (let r = this.cursorRow + 1; r < this.rows; r++) g[r] = makeBlankRow(this.cols);
      } else if (p1 === 1) {
        for (let r = 0; r < this.cursorRow; r++) g[r] = makeBlankRow(this.cols);
        const cur = g[this.cursorRow];
        if (cur !== undefined) {
          for (let c = 0; c <= this.cursorCol; c++) cur[c] = blankCell();
        }
      }
    } else if (finalByte === "K") {
      const cur = g[this.cursorRow];
      if (cur !== undefined) {
        const start = p1 === 0 ? this.cursorCol : 0;
        const end = p1 === 1 ? Math.min(this.cols - 1, this.cursorCol) : this.cols - 1;
        for (let c = start; c <= end; c++) cur[c] = blankCell();
      }
    } else if (finalByte === "X") {
      const cur = g[this.cursorRow];
      if (cur !== undefined) {
        const end = Math.min(this.cols, this.cursorCol + n1);
        for (let c = this.cursorCol; c < end; c++) cur[c] = blankCell();
      }
    } else if (finalByte === "L") {
      for (let i = 0; i < n1; i++) {
        g.splice(this.scrollBottom, 1);
        g.splice(this.cursorRow, 0, makeBlankRow(this.cols));
      }
    } else if (finalByte === "M") {
      for (let i = 0; i < n1; i++) {
        g.splice(this.cursorRow, 1);
        g.splice(this.scrollBottom, 0, makeBlankRow(this.cols));
      }
    } else if (finalByte === "@") {
      const cur = g[this.cursorRow];
      if (cur !== undefined) {
        for (let i = 0; i < n1; i++) {
          cur.splice(this.cursorCol, 0, blankCell());
          cur.pop();
        }
      }
    } else if (finalByte === "P") {
      const cur = g[this.cursorRow];
      if (cur !== undefined) {
        for (let i = 0; i < n1; i++) {
          cur.splice(this.cursorCol, 1);
          cur.push(blankCell());
        }
      }
    } else if (finalByte === "S") {
      this.scrollUp(n1);
    } else if (finalByte === "T") {
      this.scrollDown(n1);
    } else if (finalByte === "b") {
      for (let i = 0; i < n1; i++) this.putChar(this.lastChar);
    } else if (finalByte === "r") {
      this.scrollTop = Math.max(0, (p1 > 0 ? p1 : 1) - 1);
      this.scrollBottom = Math.min(this.rows - 1, (p2 > 0 ? p2 : this.rows) - 1);
      if (this.scrollBottom < this.scrollTop) {
        this.scrollTop = 0;
        this.scrollBottom = this.rows - 1;
      }
      this.cursorRow = 0;
      this.cursorCol = 0;
    } else if (finalByte === "s") {
      this.savedRow = this.cursorRow;
      this.savedCol = this.cursorCol;
    } else if (finalByte === "u") {
      this.cursorRow = this.savedRow;
      this.cursorCol = this.savedCol;
      this.clampCursor();
    }
  }

  write(chunk: string): void {
    const data = this.pending + chunk;
    this.pending = "";
    const len = data.length;
    let i = 0;
    while (i < len) {
      const code = data.charCodeAt(i);
      if (code === 0x1b) {
        if (i + 1 >= len) {
          this.pending = data.slice(i);
          break;
        }
        const next = data.charCodeAt(i + 1);
        if (next === 0x5b) {
          let j = i + 2;
          while (j < len) {
            const b = data.charCodeAt(j);
            if (b >= 0x40 && b <= 0x7e) break;
            j++;
          }
          if (j >= len) {
            this.pending = data.slice(i);
            break;
          }
          this.handleCsi(data.slice(i + 2, j), data[j] ?? "");
          i = j + 1;
          continue;
        }
        if (next === 0x5d || next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
          let j = i + 2;
          let foundTerm = false;
          while (j < len) {
            const b = data.charCodeAt(j);
            if (b === 0x07) {
              j++;
              foundTerm = true;
              break;
            }
            if (b === 0x1b && data.charCodeAt(j + 1) === 0x5c) {
              j += 2;
              foundTerm = true;
              break;
            }
            j++;
          }
          if (!foundTerm) {
            this.pending = data.slice(i);
            break;
          }
          i = j;
          continue;
        }
        if (next === 0x28 || next === 0x29) {
          if (i + 2 >= len) {
            this.pending = data.slice(i);
            break;
          }
          if (next === 0x28) {
            this.lineDrawingG0 = data[i + 2] === "0";
          }
          i += 3;
          continue;
        }
        const ch2 = data[i + 1] ?? "";
        if (ch2 === "7") {
          this.savedRow = this.cursorRow;
          this.savedCol = this.cursorCol;
        } else if (ch2 === "8") {
          this.cursorRow = this.savedRow;
          this.cursorCol = this.savedCol;
          this.clampCursor();
        } else if (ch2 === "M") {
          if (this.cursorRow <= this.scrollTop) this.scrollDown(1);
          else this.cursorRow--;
        } else if (ch2 === "D" || ch2 === "E") {
          if (this.cursorRow >= this.scrollBottom) this.scrollUp(1);
          else this.cursorRow++;
          if (ch2 === "E") this.cursorCol = 0;
        } else if (ch2 === "c") {
          this.mainGrid = makeBlankGrid(this.cols, this.rows);
          this.altGrid = makeBlankGrid(this.cols, this.rows);
          this.cursorRow = 0;
          this.cursorCol = 0;
          this.pen = defaultPen();
        }
        i += 2;
        continue;
      }

      if (code === 0x0d) {
        this.cursorCol = 0;
      } else if (code === 0x0a || code === 0x0b || code === 0x0c) {
        if (this.cursorRow >= this.scrollBottom) this.scrollUp(1);
        else this.cursorRow++;
      } else if (code === 0x08) {
        if (this.cursorCol > 0) this.cursorCol--;
      } else if (code === 0x09) {
        this.cursorCol = Math.min(this.cols - 1, (Math.floor(this.cursorCol / 8) + 1) * 8);
      } else if (code >= 0x20 && code !== 0x7f) {
        const cp = data.codePointAt(i);
        const charStr = cp !== undefined ? String.fromCodePoint(cp) : (data[i] ?? " ");
        this.putChar(charStr);
        i += charStr.length;
        continue;
      }
      i++;
    }
  }

  resize(cols: number, rows: number): void {
    this.cols = Math.max(20, cols);
    this.rows = Math.max(10, rows);
    this.scrollTop = 0;
    this.scrollBottom = this.rows - 1;
    const resizeGrid = (src: VtCell[][]): VtCell[][] => {
      const next = makeBlankGrid(this.cols, this.rows);
      for (let r = 0; r < Math.min(src.length, this.rows); r++) {
        const srcRow = src[r];
        const dstRow = next[r];
        if (srcRow === undefined || dstRow === undefined) continue;
        for (let c = 0; c < Math.min(srcRow.length, this.cols); c++) {
          const cell = srcRow[c];
          if (cell !== undefined) dstRow[c] = { ...cell };
        }
      }
      return next;
    };
    this.mainGrid = resizeGrid(this.mainGrid);
    this.altGrid = resizeGrid(this.altGrid);
    this.clampCursor();
  }

  getSyncEndCount(): number {
    return this.syncEndCount;
  }

  isAltScreen(): boolean {
    return this.altActive;
  }

  isTuiActive(): boolean {
    return this.altActive || (this.sawCup && this.sawEdOrHide);
  }

  isAppCursorKeys(): boolean {
    return this.appCursorKeys;
  }

  hasVisibleContent(): boolean {
    const active = this.grid();
    for (const row of active) {
      for (const cell of row) {
        if (cell.ch !== " ") return true;
      }
    }
    return false;
  }

  snapshot(): VtSnapshot {
    const active = this.grid();
    return {
      cols: this.cols,
      rows: this.rows,
      cursorRow: this.cursorRow,
      cursorCol: this.cursorCol,
      cursorVisible: this.cursorVisible,
      altScreen: this.altActive,
      tuiActive: this.isTuiActive(),
      appCursorKeys: this.appCursorKeys,
      grid: active.map((row) => row.map((cell) => ({ ...cell }))),
    };
  }
}
