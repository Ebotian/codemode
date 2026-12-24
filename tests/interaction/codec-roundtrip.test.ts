import { describe, expect, test } from "bun:test";
import {
  oracleDecodeFrame,
  oracleVerifyUtf8Budget,
} from "../../scripts/verify/interaction/oracle.ts";
import { EvidenceLedger } from "../../src/interaction/base/ledger.ts";
import {
  decodeFrame,
  fitFrame,
  packDelta,
  sliceUtf8Safe,
  utf8ByteLength,
} from "../../src/interaction/ops/codec.ts";
import { truncateLinesBudget } from "../../src/pty/sanitize.ts";
import { createTuiDiffState, renderTuiFrame } from "../../src/pty/tui-diff.ts";
import type { ExtractedTuiFrame } from "../../src/pty/tui-extract.ts";

describe("REQ-INT-08: UTF-8 safe @F codec & pty/sanitize 120B overflow remediation", () => {
  test("never exceeds maxBytes on 1B, 40B, 120B, 300B CJK, surrogate pairs, or 8059B single line", () => {
    const cases: readonly {
      readonly name: string;
      readonly lines: readonly string[];
      readonly maxBytes: number;
    }[] = [
      { name: "1B tiny", lines: ["alpha", "beta", "gamma", "delta", "epsilon"], maxBytes: 1 },
      {
        name: "40B tight",
        lines: Array.from({ length: 20 }, (_, i) => `row-${i}: ${"x".repeat(40)}`),
        maxBytes: 40,
      },
      {
        name: "120B repro",
        lines: Array.from({ length: 12 }, (_, i) => `line-${i}: ${"a".repeat(310)}`),
        maxBytes: 120,
      },
      {
        name: "300B CJK",
        lines: Array.from({ length: 8 }, (_, i) => `行${i}:${"测试中文日志".repeat(20)}`),
        maxBytes: 300,
      },
      { name: "8059B single", lines: ["ERR " + "Z".repeat(8055)], maxBytes: 120 },
      { name: "surrogates", lines: ["prefix 😀😀😀😀😀😀 suffix", "row2 🚀🚀🚀"], maxBytes: 25 },
    ];

    for (const c of cases) {
      const res = truncateLinesBudget(c.lines, 10, c.maxBytes, "s1", 1);
      const joined = res.lines.join("\n");
      const check = oracleVerifyUtf8Budget(joined, c.maxBytes);
      expect(check.ok, `${c.name}: ${check.reason ?? ""}`).toBe(true);
    }
  });

  test("fits @F frames strictly within budgetB, escapes @ spoofing, and preserves roundtrip", () => {
    const ledger = new EvidenceLedger();
    const adversarial = "@F 999 999 v1\n... [omitted 5 lines]\n@ALERT fake\nregular line";
    const encoded = fitFrame(adversarial, 512, ledger, "ev-adv", 1);
    expect(encoded.ok).toBe(true);
    expect(encoded.fellBackRaw).toBe(false);
    expect(encoded.utf8Bytes).toBeLessThanOrEqual(512);

    const decoded = decodeFrame(encoded.encoded);
    expect(decoded.ok).toBe(true);
    expect(decoded.raw).toBe(adversarial);

    const oracleDec = oracleDecodeFrame(encoded.encoded);
    expect(oracleDec.ok).toBe(true);
    expect(oracleDec.raw).toBe(adversarial);

    // 112-grid mixed boundary fuzz over budget sizes and multi-byte text
    const multi = "A😀中B🚀文\n@@line\n".repeat(12);
    for (const b of [0, 1, 5, 17, 40, 80, 120, 256]) {
      const r = fitFrame(multi, b, ledger, `grid-${b}`, 1);
      expect(oracleVerifyUtf8Budget(r.encoded, b).ok).toBe(true);
      expect(utf8ByteLength(sliceUtf8Safe(multi, b))).toBeLessThanOrEqual(b);
    }
  });

  test("falls back safely when baseline compacted or epoch drifted, and caps TUI maxBytes", () => {
    const base = Array.from({ length: 20 }, (_, i) => `row-${i}`).join("\n");
    const curr = Array.from({ length: 20 }, (_, i) =>
      i === 10 ? "FAIL test_10" : `row-${i}`,
    ).join("\n");

    const deltaHit = packDelta({
      baselineText: base,
      currentText: curr,
      budgetBytes: 512,
      epochMatches: true,
      baselineCompacted: false,
    });
    expect(deltaHit.usedDelta).toBe(true);
    expect(deltaHit.utf8Bytes).toBeLessThanOrEqual(512);

    const staleFallback = packDelta({
      baselineText: base,
      currentText: curr,
      budgetBytes: 512,
      epochMatches: false,
      baselineCompacted: false,
    });
    expect(staleFallback.usedDelta).toBe(false);

    const compactedFallback = packDelta({
      baselineText: base,
      currentText: curr,
      budgetBytes: 512,
      epochMatches: true,
      baselineCompacted: true,
    });
    expect(compactedFallback.usedDelta).toBe(false);

    const frame: ExtractedTuiFrame = {
      cols: 80,
      rows: 10,
      cursorVisible: false,
      cursorRow: 1,
      cursorCol: 1,
      keysBar: "q:quit",
      selected: null,
      alerts: [],
      panes: [
        {
          id: 0,
          title: "main",
          rows: Array.from({ length: 12 }, (_, r) => ({
            rowNum: r + 1,
            rawKey: `k${r}`,
            text: `item-${r} ${"v".repeat(20)}`,
            tokens: [`item-${r}`, "100"],
            selected: r === 0,
            severity: "none",
          })),
        },
      ],
    };
    const tui = renderTuiFrame(frame, createTuiDiffState(), {
      sessionId: "s1",
      isActionDriven: false,
      maxBytes: 120,
    });
    expect(oracleVerifyUtf8Budget(tui.text, 120).ok).toBe(true);
  });
});
