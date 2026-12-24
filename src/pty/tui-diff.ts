import { sliceUtf8Safe, utf8ByteLength } from "../interaction/ops/codec.ts";
import { type FieldScore, OnlineBayesFocus, parseNumericToken } from "./tui-bayes.ts";
import type { ExtractedTuiFrame, TuiPane, TuiRow } from "./tui-extract.ts";

export interface TuiDiffState {
  readonly lastFrame: ExtractedTuiFrame | null;
  readonly lastKeysBar: string | null;
  readonly bayes: OnlineBayesFocus;
  readonly frameCount: number;
}

export function createTuiDiffState(): TuiDiffState {
  return {
    lastFrame: null,
    lastKeysBar: null,
    bayes: new OnlineBayesFocus(),
    frameCount: 0,
  };
}

export interface RenderTuiOptions {
  readonly sessionId: string;
  readonly isActionDriven: boolean;
  readonly full?: boolean;
  readonly focusPane?: number;
  readonly maxLines?: number;
  readonly maxBytes?: number;
}

export interface RenderTuiResult {
  readonly text: string;
  readonly next: TuiDiffState;
  readonly truncated: boolean;
  readonly omittedLines: number;
  readonly logCommand: string | null;
}

function formatAnnotatedRow(row: TuiRow): string {
  const tags: string[] = [];
  if (row.selected) tags.push("[*]");
  if (row.severity === "alert") tags.push("[!]");
  else if (row.severity === "warn") tags.push("[~]");
  const prefix = tags.length > 0 ? `${tags.join("")} ` : "";
  return `${prefix}${row.text}`;
}

function buildRowMap(pane: TuiPane): ReadonlyMap<number, TuiRow> {
  const map = new Map<number, TuiRow>();
  for (const row of pane.rows) {
    map.set(row.rowNum, row);
  }
  return map;
}

function computeStructuralChangeRatio(prev: ExtractedTuiFrame, curr: ExtractedTuiFrame): number {
  if (prev.panes.length !== curr.panes.length) return 1;
  let total = 0;
  let changed = 0;
  for (let p = 0; p < curr.panes.length; p++) {
    const prevPane = prev.panes[p];
    const currPane = curr.panes[p];
    if (prevPane === undefined || currPane === undefined) continue;
    const prevRows = buildRowMap(prevPane);
    const currRows = buildRowMap(currPane);
    const allNums = new Set<number>([...prevRows.keys(), ...currRows.keys()]);
    for (const rn of allNums) {
      total++;
      const a = prevRows.get(rn);
      const b = currRows.get(rn);
      if (a === undefined || b === undefined || a.tokens.length !== b.tokens.length) {
        changed++;
      } else if (a.tokens.length === 0 && a.text !== b.text) {
        changed++;
      }
    }
  }
  return total === 0 ? 0 : changed / total;
}

function renderFullFrame(
  frame: ExtractedTuiFrame,
  state: TuiDiffState,
  opts: RenderTuiOptions,
): RenderTuiResult {
  const maxLines = opts.maxLines ?? 120;
  const out: string[] = [
    `@TUI_FULL cols=${frame.cols} rows=${frame.rows} panes=${frame.panes.length}`,
  ];
  if (frame.selected !== null) {
    out.push(
      `@SEL    P${frame.selected.paneId}:L${frame.selected.rowNum} [*] ${frame.selected.text}`,
    );
  }
  if (frame.alerts.length > 0) {
    const topAlerts = frame.alerts
      .slice(0, 4)
      .map((a) => `P${a.paneId}:L${a.rowNum} ${a.severity === "alert" ? "[!]" : "[~]"} ${a.text}`);
    out.push(`@ALERT  ${topAlerts.join(" | ")}`);
  }
  if (frame.cursorVisible) {
    out.push(`@CURSOR ${frame.cursorRow},${frame.cursorCol}`);
  }
  if (frame.keysBar !== null) {
    out.push(`@KEYS   ${frame.keysBar}`);
  }

  let omittedLines = 0;
  let truncated = false;
  let logCommand: string | null = null;

  const targetPanes =
    opts.focusPane !== undefined ? frame.panes.filter((p) => p.id === opts.focusPane) : frame.panes;

  const perPaneCap = Math.max(
    8,
    Math.floor((maxLines - out.length - 4) / Math.max(1, targetPanes.length)),
  );

  for (const pane of targetPanes) {
    out.push(`@PANE[${pane.id}] ${pane.title} (${pane.rows.length}L)`);
    const rowsToShow = pane.rows.length <= perPaneCap ? pane.rows : pane.rows.slice(0, perPaneCap);
    for (const row of rowsToShow) {
      out.push(`  L${row.rowNum}: ${formatAnnotatedRow(row)}`);
      for (let c = 0; c < row.tokens.length; c++) {
        const tok = row.tokens[c] ?? "";
        const key = `P${pane.id}:${row.rawKey}:c${c}`;
        const num = parseNumericToken(tok);
        state.bayes.observeAndScore({
          key,
          changed: false,
          isActionDriven: opts.isActionDriven,
          numericValue: num,
          semanticPriority: false,
        });
        state.bayes.commitEmitted(key, num);
      }
    }
    if (pane.rows.length > rowsToShow.length) {
      const rem = pane.rows.length - rowsToShow.length;
      omittedLines += rem;
      truncated = true;
      const hint = `cm-pty screen ${opts.sessionId} --pane ${pane.id} --lines ${rowsToShow.length + 1}-${pane.rows.length}`;
      if (logCommand === null) logCommand = hint;
      out.push(`  ... [+${rem} lines; inspect: ${hint}]`);
    }
  }

  const renderedText = out.join("\n");
  const finalText =
    opts.maxBytes !== undefined && utf8ByteLength(renderedText) > opts.maxBytes
      ? sliceUtf8Safe(renderedText, Math.max(0, opts.maxBytes))
      : renderedText;

  return {
    text: finalText,
    next: {
      lastFrame: frame,
      lastKeysBar: frame.keysBar,
      bayes: state.bayes,
      frameCount: state.frameCount + 1,
    },
    truncated: truncated || finalText.length < renderedText.length,
    omittedLines,
    logCommand,
  };
}

interface PendingFieldUpdate {
  readonly paneId: number;
  readonly paneTitle: string;
  readonly row: TuiRow;
  readonly kind: "row-added" | "row-removed" | "field-delta";
  readonly fieldKey: string;
  readonly numericValue: number | null;
  readonly summary: string;
}

export function renderTuiFrame(
  frame: ExtractedTuiFrame,
  state: TuiDiffState,
  opts: RenderTuiOptions,
): RenderTuiResult {
  const prev = state.lastFrame;
  if (prev === null || opts.full === true) {
    return renderFullFrame(frame, state, opts);
  }
  const structRatio = computeStructuralChangeRatio(prev, frame);
  if (structRatio > 0.65) {
    return renderFullFrame(frame, state, opts);
  }

  const targetPanes =
    opts.focusPane !== undefined ? frame.panes.filter((p) => p.id === opts.focusPane) : frame.panes;

  const scores: FieldScore[] = [];
  const updates: PendingFieldUpdate[] = [];
  const structuralPanes = new Set<number>();

  for (const pane of targetPanes) {
    const prevPane = prev.panes.find((p) => p.id === pane.id);
    if (prevPane === undefined) {
      structuralPanes.add(pane.id);
      for (const row of pane.rows) {
        const fk = `P${pane.id}:row:${row.rowNum}:add`;
        const sc = state.bayes.observeAndScore({
          key: fk,
          changed: true,
          isActionDriven: opts.isActionDriven,
          numericValue: null,
          semanticPriority: true,
        });
        scores.push(sc);
        updates.push({
          paneId: pane.id,
          paneTitle: pane.title,
          row,
          kind: "row-added",
          fieldKey: fk,
          numericValue: null,
          summary: `+ L${row.rowNum}: ${formatAnnotatedRow(row)}`,
        });
      }
      continue;
    }

    const prevMap = buildRowMap(prevPane);
    const currMap = buildRowMap(pane);

    for (const [rn, oldRow] of prevMap) {
      if (!currMap.has(rn)) {
        structuralPanes.add(pane.id);
        const fk = `P${pane.id}:row:${rn}:del`;
        const sc = state.bayes.observeAndScore({
          key: fk,
          changed: true,
          isActionDriven: opts.isActionDriven,
          numericValue: null,
          semanticPriority: true,
        });
        scores.push(sc);
        updates.push({
          paneId: pane.id,
          paneTitle: pane.title,
          row: oldRow,
          kind: "row-removed",
          fieldKey: fk,
          numericValue: null,
          summary: `- L${rn}: ${formatAnnotatedRow(oldRow)}`,
        });
      }
    }

    for (const row of pane.rows) {
      const oldRow = prevMap.get(row.rowNum);
      if (oldRow === undefined) {
        structuralPanes.add(pane.id);
        const fk = `P${pane.id}:row:${row.rowNum}:add`;
        const sc = state.bayes.observeAndScore({
          key: fk,
          changed: true,
          isActionDriven: opts.isActionDriven,
          numericValue: null,
          semanticPriority: true,
        });
        scores.push(sc);
        updates.push({
          paneId: pane.id,
          paneTitle: pane.title,
          row,
          kind: "row-added",
          fieldKey: fk,
          numericValue: null,
          summary: `+ L${row.rowNum}: ${formatAnnotatedRow(row)}`,
        });
        continue;
      }

      const styleChanged = oldRow.selected !== row.selected || oldRow.severity !== row.severity;
      if (styleChanged && oldRow.text === row.text) {
        const fk = `P${pane.id}:${row.rawKey}:style`;
        const sc = state.bayes.observeAndScore({
          key: fk,
          changed: true,
          isActionDriven: opts.isActionDriven,
          numericValue: null,
          semanticPriority: true,
        });
        scores.push(sc);
        updates.push({
          paneId: pane.id,
          paneTitle: pane.title,
          row,
          kind: "field-delta",
          fieldKey: fk,
          numericValue: null,
          summary: `~ L${row.rowNum}: ${formatAnnotatedRow(row)}`,
        });
      }

      if (oldRow.tokens.length !== row.tokens.length) {
        const fk = `P${pane.id}:row:${row.rowNum}:shape`;
        const sc = state.bayes.observeAndScore({
          key: fk,
          changed: true,
          isActionDriven: opts.isActionDriven,
          numericValue: null,
          semanticPriority: true,
        });
        scores.push(sc);
        updates.push({
          paneId: pane.id,
          paneTitle: pane.title,
          row,
          kind: "field-delta",
          fieldKey: fk,
          numericValue: null,
          summary: `~ L${row.rowNum}: ${formatAnnotatedRow(row)}`,
        });
        continue;
      }

      for (let c = 0; c < row.tokens.length; c++) {
        const oldTok = oldRow.tokens[c] ?? "";
        const newTok = row.tokens[c] ?? "";
        const fk = `P${pane.id}:${row.rawKey}:c${c}`;
        const num = parseNumericToken(newTok);
        const changed = oldTok !== newTok;
        const semanticPriority =
          row.selected || row.severity !== "none" || (changed && num === null);
        const sc = state.bayes.observeAndScore({
          key: fk,
          changed,
          isActionDriven: opts.isActionDriven,
          numericValue: num,
          semanticPriority,
        });
        scores.push(sc);
        if (changed) {
          updates.push({
            paneId: pane.id,
            paneTitle: pane.title,
            row,
            kind: "field-delta",
            fieldKey: fk,
            numericValue: num,
            summary: `${oldTok}->${newTok}`,
          });
        }
      }
    }
  }

  const { emitted, suppressedCount } = state.bayes.selectSparse(scores);
  const emittedByPane = new Map<number, { readonly title: string; readonly lines: string[] }>();

  for (const upd of updates) {
    if (!emitted.has(upd.fieldKey)) continue;
    state.bayes.commitEmitted(upd.fieldKey, upd.numericValue);
    let bucket = emittedByPane.get(upd.paneId);
    if (bucket === undefined) {
      bucket = { title: upd.paneTitle, lines: [] };
      emittedByPane.set(upd.paneId, bucket);
    }
    if (upd.kind === "field-delta" && !upd.summary.startsWith("~ ")) {
      bucket.lines.push(`  L${upd.row.rowNum} [${upd.row.rawKey}]: ${upd.summary}`);
    } else {
      bucket.lines.push(`  ${upd.summary}`);
    }
  }

  const changedPanes = targetPanes
    .filter((p) => emittedByPane.has(p.id) || structuralPanes.has(p.id))
    .map((p) => `P${p.id}`);
  const unchangedPanes = targetPanes
    .filter((p) => !emittedByPane.has(p.id) && !structuralPanes.has(p.id))
    .map((p) => `P${p.id}(${p.title})`);

  const out: string[] = [
    `@TUI_DELTA changed=${changedPanes.join(",") || "none"} unchanged=${unchangedPanes.join(",") || "none"}`,
  ];

  const prevSel = prev.selected;
  const currSel = frame.selected;
  if (
    currSel !== null &&
    (prevSel === null ||
      prevSel.paneId !== currSel.paneId ||
      prevSel.rowNum !== currSel.rowNum ||
      prevSel.text !== currSel.text)
  ) {
    const oldDesc = prevSel ? `P${prevSel.paneId}:L${prevSel.rowNum}` : "none";
    out.push(`@SEL    ${oldDesc} -> P${currSel.paneId}:L${currSel.rowNum} [*] ${currSel.text}`);
  }

  if (
    frame.cursorVisible &&
    (frame.cursorRow !== prev.cursorRow || frame.cursorCol !== prev.cursorCol)
  ) {
    out.push(`@CURSOR ${frame.cursorRow},${frame.cursorCol}`);
  }

  if (frame.alerts.length > 0) {
    const prevAlertTexts = new Set(prev.alerts.map((a) => `${a.paneId}:${a.rowNum}:${a.text}`));
    const freshAlerts = frame.alerts.filter(
      (a) => !prevAlertTexts.has(`${a.paneId}:${a.rowNum}:${a.text}`),
    );
    if (freshAlerts.length > 0) {
      out.push(
        `@ALERT  ${freshAlerts
          .slice(0, 4)
          .map(
            (a) => `P${a.paneId}:L${a.rowNum} ${a.severity === "alert" ? "[!]" : "[~]"} ${a.text}`,
          )
          .join(" | ")}`,
      );
    }
  }

  if (frame.keysBar !== null && frame.keysBar !== state.lastKeysBar) {
    out.push(`@KEYS   ${frame.keysBar}`);
  }

  for (const pane of targetPanes) {
    const bucket = emittedByPane.get(pane.id);
    if (bucket === undefined || bucket.lines.length === 0) continue;
    out.push(`@PANE[${pane.id}] ${bucket.title}`);
    out.push(...bucket.lines);
  }

  if (suppressedCount > 0) {
    out.push(
      `@JITTER_FOLDED ${suppressedCount} low-surprisal ticks; full: cm-pty screen ${opts.sessionId} --full`,
    );
  }

  const deltaText = out.join("\n");
  const finalDeltaText =
    opts.maxBytes !== undefined && utf8ByteLength(deltaText) > opts.maxBytes
      ? sliceUtf8Safe(deltaText, Math.max(0, opts.maxBytes))
      : deltaText;

  return {
    text: finalDeltaText,
    next: {
      lastFrame: frame,
      lastKeysBar: frame.keysBar,
      bayes: state.bayes,
      frameCount: state.frameCount + 1,
    },
    truncated: finalDeltaText.length < deltaText.length,
    omittedLines: 0,
    logCommand: null,
  };
}
