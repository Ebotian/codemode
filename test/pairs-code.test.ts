import { describe, expect, test } from "bun:test";
import type { DiagnosticCode } from "../src/core/codes.ts";
import { type CmConfig, DEFAULT_CONFIG } from "../src/core/config.ts";
import { evaluateFile } from "../src/core/engine.ts";

function checkSrc(code: string, config: CmConfig = DEFAULT_CONFIG, strict = false) {
  return evaluateFile(
    { filePath: "src/sample.ts", cwd: "/workspace", content: code, strict },
    config,
  );
}

function expectCodePair(
  badSrc: string,
  goodSrc: string,
  code: DiagnosticCode,
  config: CmConfig = DEFAULT_CONFIG,
): void {
  const bad = checkSrc(badSrc, config);
  expect(bad.diagnostics.some((d) => d.code === code)).toBe(true);
  const good = checkSrc(goodSrc, config);
  expect(good.diagnostics.some((d) => d.code === code)).toBe(false);
}

describe("single-variable positive/negative pairs for code rules & pragmas", () => {
  test("E401: empty catch vs handled catch", () => {
    expectCodePair("try { work(); } catch (e) {}", "try { work(); } catch (e) { log(e); }", "E401");
  });

  test("E402: as any vs typed assertion", () => {
    expectCodePair("const x = raw as any;", "const x = raw as Record<string, unknown>;", "E402");
  });

  test("E403: @ts-ignore vs @ts-expect-error (and ignores string literals)", () => {
    expectCodePair(
      "// @ts-ignore\nconst x = 1;",
      "// @ts-expect-error narrow boundary\nconst x = 1;",
      "E403",
    );
    const literalOk = checkSrc('const doc = "// @ts-ignore";');
    expect(literalOk.ok).toBe(true);
    expect(literalOk.diagnostics.length).toBe(0);
  });

  test("W404: numeric setTimeout >= 500ms warns vs short or signal-driven", () => {
    expectCodePair("setTimeout(poll, 1200);", "queueMicrotask(poll);", "W404");
    const v = checkSrc("setTimeout(poll, 1200);");
    expect(v.ok).toBe(true);
    expect(v.warnCount).toBe(1);
  });

  test("W405: oversized file warns vs within limit", () => {
    const cfg: CmConfig = { ...DEFAULT_CONFIG, maxFileLines: 5 };
    expectCodePair("const a = 1;\n".repeat(7), "const a = 1;\n".repeat(3), "W405", cfg);
  });

  test("E001/E002/E003/W001 pragma diagnostics and cm-next/cm-push/cm-pop", () => {
    const missingReason = checkSrc("// cm-next[E401]\ntry { a(); } catch {}");
    expect(missingReason.diagnostics.some((d) => d.code === "E001")).toBe(true);

    const suppressHard = checkSrc("// cm-next[E301]: allow\nconst x = 1;");
    expect(suppressHard.diagnostics.some((d) => d.code === "E002")).toBe(true);

    const unclosedPush = checkSrc("// cm-push\n// cm-skip[E402]: legacy\nconst x = y as any;");
    expect(unclosedPush.diagnostics.some((d) => d.code === "E003")).toBe(true);

    const unused = checkSrc("// cm-next[E401]: stale\nconst x = 1;");
    expect(unused.ok).toBe(true);
    expect(unused.diagnostics[0]?.code).toBe("W001");

    const suppressedClean = checkSrc(
      "// cm-push\n// cm-skip[E402]: untyped boundary\nconst a = x as any;\n// cm-pop\n",
    );
    expect(suppressedClean.ok).toBe(true);
    expect(suppressedClean.diagnostics.length).toBe(0);
  });

  test("ignores pragma-looking text inside string literals", () => {
    const v = checkSrc(
      'const sample = "// cm-next[E401]\\n// cm-next[E301]: nope";\nexport { sample };',
    );
    expect(v.ok).toBe(true);
    expect(v.diagnostics.length).toBe(0);
  });

  test("Clang severity overrides and hard-error immutability", () => {
    const strict = checkSrc("setTimeout(poll, 1200);", DEFAULT_CONFIG, true);
    expect(strict.ok).toBe(false);
    expect(strict.diagnostics[0]?.severity).toBe("error");

    const disabledWarn = checkSrc("setTimeout(poll, 1200);", {
      ...DEFAULT_CONFIG,
      diagnostics: { ...DEFAULT_CONFIG.diagnostics, off: ["W404"] },
    });
    expect(disabledWarn.diagnostics.length).toBe(0);

    // Hard errors (E001) cannot be turned off or downgraded to warn
    const cannotDisableHard = checkSrc("// cm-next[E401]\ntry { f(); } catch {}", {
      ...DEFAULT_CONFIG,
      diagnostics: { ...DEFAULT_CONFIG.diagnostics, off: ["E001", "meta"], warn: ["E001"] },
    });
    expect(cannotDisableHard.ok).toBe(false);
    expect(
      cannotDisableHard.diagnostics.some((d) => d.code === "E001" && d.severity === "error"),
    ).toBe(true);
  });
});
