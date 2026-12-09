export interface DebuggerSnapshot {
  readonly regs: Readonly<Record<string, string>>;
  readonly stack: readonly string[];
  readonly backtrace: readonly string[];
  readonly stopCount: number;
}

export interface CompressDebuggerResult {
  readonly text: string;
  readonly next: DebuggerSnapshot;
}

export const EMPTY_DEBUGGER_SNAPSHOT: DebuggerSnapshot = {
  regs: {},
  stack: [],
  backtrace: [],
  stopCount: 0,
};

const PWNDBG_SECTION_RE = /^-+\[\s*([A-Za-z0-9_ -]+?)(?:\s*\/[^\]]*)?\s*\]-+$/;
const GEF_SECTION_RE =
  /^-{2,}\s*(registers|stack|code(?::[\w:-]+)?|threads|trace|backtrace)\s*-{2,}$/i;
const RULE_ONLY_RE = /^[-=+]{8,}$/;
const PWNDBG_REG_RE = /^\*?\s*([A-Za-z0-9_]+)\s{1,}(.+)$/;
const GEF_REG_RE = /^\$([A-Za-z0-9_]+)\s*:\s*(.+)$/;

function canonicalSectionName(rawTitle: string): string {
  const upper = rawTitle.trim().toUpperCase();
  if (upper.startsWith("REG")) return "REG";
  if (upper.startsWith("DISASM") || upper.startsWith("CODE")) return "DISASM";
  if (upper.startsWith("STACK")) return "STACK";
  if (upper.startsWith("BACKTRACE") || upper.startsWith("TRACE")) return "BT";
  if (upper.startsWith("THREADS")) return "THREADS";
  return upper.replace(/\s+/g, "_");
}

function isRichPanelOutput(lines: readonly string[]): boolean {
  for (const line of lines) {
    const trimmed = line.trim();
    if (PWNDBG_SECTION_RE.test(trimmed) || GEF_SECTION_RE.test(trimmed)) {
      return true;
    }
  }
  return false;
}

function parseRegisterLine(line: string): { readonly name: string; readonly val: string } | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;
  const gefMatch = GEF_REG_RE.exec(trimmed);
  if (gefMatch !== null) {
    const name = (gefMatch[1] ?? "").toUpperCase();
    const val = (gefMatch[2] ?? "").trim();
    if (name.length > 0 && val.length > 0) return { name, val };
  }
  const pwnMatch = PWNDBG_REG_RE.exec(trimmed);
  if (pwnMatch !== null) {
    const name = (pwnMatch[1] ?? "").toUpperCase();
    const val = (pwnMatch[2] ?? "").trim();
    if (name.length >= 2 && name.length <= 8 && val.length > 0) {
      return { name, val };
    }
  }
  return null;
}

function isZeroRegisterVal(val: string): boolean {
  return val === "0" || val === "0x0" || /^0x0+$/.test(val);
}

const KEY_POINTER_REGS = new Set([
  "RIP",
  "EIP",
  "PC",
  "RSP",
  "ESP",
  "SP",
  "RBP",
  "EBP",
  "FP",
  "EFLAGS",
  "CPSR",
]);

function formatRegisterSection(
  bodyLines: readonly string[],
  prevRegs: Readonly<Record<string, string>>,
): { readonly outLines: readonly string[]; readonly parsedRegs: Readonly<Record<string, string>> } {
  const parsed: Record<string, string> = {};
  const extraLines: string[] = [];

  for (const line of bodyLines) {
    const reg = parseRegisterLine(line);
    if (reg !== null) {
      parsed[reg.name] = reg.val;
    } else if (line.trim().length > 0) {
      extraLines.push(line);
    }
  }

  const names = Object.keys(parsed);
  if (names.length === 0) {
    return { outLines: ["@REG", ...bodyLines], parsedRegs: parsed };
  }

  const prevNames = Object.keys(prevRegs);
  if (prevNames.length > 0) {
    const changed: string[] = [];
    let unchanged = 0;
    for (const name of names) {
      const curVal = parsed[name] ?? "";
      const oldVal = prevRegs[name];
      if (oldVal === undefined) {
        changed.push(`  ${name}: ${curVal}`);
      } else if (oldVal !== curVal) {
        changed.push(`  ${name}: ${oldVal} -> ${curVal}`);
      } else {
        unchanged++;
      }
    }
    const header =
      changed.length === 0
        ? `@REG_DELTA (unchanged, ${unchanged} regs)`
        : `@REG_DELTA (${changed.length} changed, ${unchanged} unchanged)`;
    return {
      outLines: [header, ...changed, ...extraLines],
      parsedRegs: parsed,
    };
  }

  // First stop: suppress zeroed non-pointer registers
  const kept: string[] = [];
  let zeroCount = 0;
  for (const name of names) {
    const val = parsed[name] ?? "";
    if (isZeroRegisterVal(val) && !KEY_POINTER_REGS.has(name)) {
      zeroCount++;
    } else {
      kept.push(`  ${name} ${val}`);
    }
  }
  if (zeroCount > 0) {
    kept.push(`  (+${zeroCount} zero regs)`);
  }
  return {
    outLines: ["@REG", ...kept, ...extraLines],
    parsedRegs: parsed,
  };
}

function formatStackSection(
  stackLines: readonly string[],
  prevStack: readonly string[],
): readonly string[] {
  if (stackLines.length === 0) return [];
  if (prevStack.length === 0) {
    return ["@STACK", ...stackLines];
  }
  const sameAll =
    stackLines.length === prevStack.length && stackLines.every((l, idx) => l === prevStack[idx]);
  if (sameAll) {
    return [`@STACK (unchanged, ${stackLines.length} slots)`];
  }
  const prevSet = new Set(prevStack);
  const changed: string[] = [];
  let unchanged = 0;
  for (const line of stackLines) {
    if (prevSet.has(line)) {
      unchanged++;
    } else {
      changed.push(line);
    }
  }
  return [`@STACK_DELTA (${changed.length} changed, ${unchanged} unchanged)`, ...changed];
}

function formatBacktraceSection(
  btLines: readonly string[],
  prevBt: readonly string[],
): readonly string[] {
  if (btLines.length === 0) return [];
  const sameAll = btLines.length === prevBt.length && btLines.every((l, idx) => l === prevBt[idx]);
  if (sameAll) {
    return [`@BT (unchanged, ${btLines.length} frames)`];
  }
  if (
    prevBt.length >= 2 &&
    btLines.length === prevBt.length &&
    btLines.slice(1).every((l, idx) => l === prevBt[idx + 1])
  ) {
    return [
      `@BT_DELTA (frame 0 changed, ${btLines.length - 1} callers unchanged)`,
      btLines[0] ?? "",
    ];
  }
  return ["@BT", ...btLines];
}

export function compressDebuggerOutput(
  cleanText: string,
  prev: DebuggerSnapshot | null,
): CompressDebuggerResult {
  const lines = cleanText.split("\n");
  if (!isRichPanelOutput(lines)) {
    return {
      text: cleanText,
      next: prev ?? EMPTY_DEBUGGER_SNAPSHOT,
    };
  }

  const prevSnap = prev ?? EMPTY_DEBUGGER_SNAPSHOT;
  interface Block {
    readonly section: string | null;
    readonly lines: string[];
  }
  const blocks: Block[] = [];
  let current: Block = { section: null, lines: [] };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("LEGEND:") || trimmed.startsWith("[ Legend:")) {
      continue;
    }
    if (RULE_ONLY_RE.test(trimmed)) {
      continue;
    }
    const pwnSec = PWNDBG_SECTION_RE.exec(trimmed);
    if (pwnSec !== null) {
      if (current.section !== null || current.lines.length > 0) {
        blocks.push(current);
      }
      current = { section: canonicalSectionName(pwnSec[1] ?? "SEC"), lines: [] };
      continue;
    }
    const gefSec = GEF_SECTION_RE.exec(trimmed);
    if (gefSec !== null) {
      if (current.section !== null || current.lines.length > 0) {
        blocks.push(current);
      }
      current = { section: canonicalSectionName(gefSec[1] ?? "SEC"), lines: [] };
      continue;
    }
    current.lines.push(line);
  }
  if (current.section !== null || current.lines.length > 0) {
    blocks.push(current);
  }

  let nextRegs: Readonly<Record<string, string>> = prevSnap.regs;
  let nextStack: readonly string[] = prevSnap.stack;
  let nextBt: readonly string[] = prevSnap.backtrace;
  const out: string[] = [];

  for (const block of blocks) {
    if (block.section === null) {
      for (const l of block.lines) {
        if (l.trim().length > 0) out.push(l);
      }
      continue;
    }
    if (block.section === "REG") {
      const regRes = formatRegisterSection(block.lines, prevSnap.regs);
      if (Object.keys(regRes.parsedRegs).length > 0) {
        nextRegs = regRes.parsedRegs;
      }
      out.push(...regRes.outLines);
      continue;
    }
    if (block.section === "STACK") {
      const stackLines = block.lines.filter((l) => l.trim().length > 0);
      out.push(...formatStackSection(stackLines, prevSnap.stack));
      if (stackLines.length > 0) {
        nextStack = stackLines;
      }
      continue;
    }
    if (block.section === "BT") {
      const btLines = block.lines.filter((l) => l.trim().length > 0);
      out.push(...formatBacktraceSection(btLines, prevSnap.backtrace));
      if (btLines.length > 0) {
        nextBt = btLines;
      }
      continue;
    }
    const nonEmpty = block.lines.filter((l) => l.trim().length > 0);
    if (nonEmpty.length > 0) {
      out.push(`@${block.section}`);
      out.push(...nonEmpty);
    }
  }

  return {
    text: out.join("\n"),
    next: {
      regs: nextRegs,
      stack: nextStack,
      backtrace: nextBt,
      stopCount: prevSnap.stopCount + 1,
    },
  };
}
