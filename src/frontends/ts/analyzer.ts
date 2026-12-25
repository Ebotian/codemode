import ts from "typescript";
import {
  type Diagnostic,
  formatFileRepro,
  formatShellRepro,
  type SourceSpan,
} from "../../core/diagnostics/diagnostic.ts";
import { getParseDiagnostics } from "./erasable-types.ts";
import {
  containsCallTo,
  extractPathArg,
  extractShellCommandArg,
  getCallCalleeName,
  getNumericLiteralValue,
  getScriptKind,
  isShadowedLocalObject,
  isStaticString,
  nodeToSpan,
  scanCommentDirectives,
  unwrapParens,
} from "./helpers.ts";

export interface TsAnalyzeOptions {
  readonly filePath: string;
  readonly code: string;
  readonly mode: "file" | "codemode";
  readonly maxFileLines: number;
  readonly forbidShell: boolean;
  readonly allowDynamicShell?: boolean;
  readonly checkEmbeddedCommand?: (command: string, span: SourceSpan) => readonly Diagnostic[];
  readonly checkEmbeddedPathWrite?: (filePath: string, span: SourceSpan) => readonly Diagnostic[];
}

const SHELL_CALL_NAMES = new Set([
  "bash",
  "exec",
  "execSync",
  "sh",
  "run_shell_command",
  "run_command",
  "exec_command",
]);
const TOOLS_SHELL_METHODS = new Set([
  "bash",
  "exec",
  "execSync",
  "sh",
  "shell",
  "shell_command",
  "run_shell_command",
  "run_command",
  "exec_command",
]);
const ANY_OWNER_SHELL_METHODS = new Set([
  "bash",
  "execSync",
  "run_shell_command",
  "run_command",
  "exec_command",
]);
const TIME_CLOCK_NAMES = new Set(["Date.now", "performance.now"]);
const TIMER_NAMES = new Set(["setTimeout", "setInterval"]);

function isShellCalleeExpression(calleeExpr: ts.Expression): boolean {
  const inner = unwrapParens(calleeExpr);
  if (ts.isIdentifier(inner)) {
    return SHELL_CALL_NAMES.has(inner.text);
  }
  if (ts.isPropertyAccessExpression(inner)) {
    const method = inner.name.text;
    const owner = unwrapParens(inner.expression);
    if (ts.isIdentifier(owner) && owner.text === "tools" && TOOLS_SHELL_METHODS.has(method)) {
      return !isShadowedLocalObject(owner);
    }
    if (ANY_OWNER_SHELL_METHODS.has(method)) {
      if (ts.isIdentifier(owner) && isShadowedLocalObject(owner)) {
        return false;
      }
      return true;
    }
  }
  return false;
}

function extractSingleCallFromFunction(
  fn: ts.ArrowFunction | ts.FunctionExpression,
): ts.CallExpression | null {
  if (ts.isCallExpression(fn.body)) {
    return fn.body;
  }
  if (ts.isBlock(fn.body) && fn.body.statements.length === 1) {
    const stmt = fn.body.statements[0];
    if (
      stmt !== undefined &&
      ts.isExpressionStatement(stmt) &&
      ts.isCallExpression(stmt.expression)
    ) {
      return stmt.expression;
    }
    if (
      stmt !== undefined &&
      ts.isReturnStatement(stmt) &&
      stmt.expression !== undefined &&
      ts.isCallExpression(stmt.expression)
    ) {
      return stmt.expression;
    }
  }
  return null;
}

function isToolsPathWriteCallee(calleeExpr: ts.Expression): boolean {
  const inner = unwrapParens(calleeExpr);
  if (!ts.isPropertyAccessExpression(inner)) return false;
  const owner = unwrapParens(inner.expression);
  if (!ts.isIdentifier(owner) || owner.text !== "tools") return false;
  const method = inner.name.text;
  return method === "write" || method === "edit";
}

function isAbortOnlyTimeoutCallback(expr: ts.Expression | undefined): boolean {
  if (expr === undefined) return false;
  const cb = unwrapParens(expr);
  if (!ts.isArrowFunction(cb) && !ts.isFunctionExpression(cb)) return false;
  const call = extractSingleCallFromFunction(cb);
  if (call === null) return false;
  return ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "abort";
}

export function analyzeTypeScript(options: TsAnalyzeOptions): readonly Diagnostic[] {
  const {
    filePath,
    code,
    mode,
    maxFileLines,
    forbidShell,
    allowDynamicShell = false,
    checkEmbeddedCommand,
    checkEmbeddedPathWrite,
  } = options;
  const sf = ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    true,
    mode === "codemode" ? ts.ScriptKind.TS : getScriptKind(filePath),
  );
  const diagnostics: Diagnostic[] = [];
  const suppressedTimerCalls = new Set<ts.Node>();

  const makeRepro = (
    codeId: "E004" | "E101" | "E104" | "E105" | "E401" | "E402" | "E403" | "W404" | "W405",
  ): string => (mode === "codemode" ? formatShellRepro(code) : formatFileRepro(filePath, codeId));

  if (mode === "codemode") {
    const parseErrs = getParseDiagnostics(sf);
    if (parseErrs.length > 0) {
      const first = parseErrs[0];
      const startOff = Math.max(0, Math.min(code.length, first?.start ?? 0));
      const endOff = Math.max(
        startOff,
        Math.min(code.length, startOff + Math.max(1, first?.length ?? 1)),
      );
      const sPos = sf.getLineAndCharacterOfPosition(startOff);
      const ePos = sf.getLineAndCharacterOfPosition(endOff);
      const msg =
        first !== undefined
          ? ts.flattenDiagnosticMessageText(first.messageText, " ")
          : "TypeScript parse error";
      const fixHint =
        msg.includes("Unterminated string literal") || msg.includes("Unterminated template literal")
          ? "fix JS syntax (use backticks `...` for multiline strings, or tools.write for scripts)"
          : "fix JS/TS syntax error (check quotes, escapes, and commas)";
      const lineText = (code.split(/\r?\n/)[sPos.line] ?? "").trim();
      const rawSlice =
        code
          .slice(startOff, Math.min(code.length, Math.max(endOff, startOff + 1)))
          .split(/\r?\n/)[0]
          ?.trim() ?? "";
      diagnostics.push({
        code: "E004",
        severity: "error",
        span: {
          source: filePath,
          startLine: sPos.line + 1,
          startCol: sPos.character + 1,
          endLine: ePos.line + 1,
          endCol:
            ePos.line === sPos.line
              ? Math.max(sPos.character + 1, ePos.character + 1)
              : ePos.character + 1,
        },
        message: `TS parse error: ${msg}`,
        snippet: (rawSlice.length > 0 ? rawSlice : lineText).slice(0, 120),
        fix: fixHint,
        repro: makeRepro("E004"),
      });
      return diagnostics;
    }
  }

  if (mode === "file") {
    const lineCount = code.length === 0 ? 0 : code.split(/\r?\n/).length;
    if (lineCount > maxFileLines) {
      diagnostics.push({
        code: "W405",
        severity: "warn",
        span: { source: filePath, startLine: 1, startCol: 1, endLine: 1, endCol: 1 },
        message: `file has ${lineCount} lines, exceeding maxFileLines (${maxFileLines})`,
        fix: "split cohesive modules along semantic boundaries",
        repro: makeRepro("W405"),
      });
    }
    scanCommentDirectives(sf, code, diagnostics);
  }

  const reportShellEscape = (
    node: ts.Node,
    argExpr: ts.Expression | undefined,
    snippetText: string,
  ): void => {
    const span = nodeToSpan(sf, node);
    if (forbidShell) {
      diagnostics.push({
        code: "E105",
        severity: "error",
        span,
        message: "raw shell invocation is forbidden when codemode.forbidShell is enabled",
        snippet: snippetText,
        fix: "use typed runtime primitives instead of shell commands",
        repro: makeRepro("E105"),
      });
      return;
    }
    if (argExpr === undefined) return;
    const staticCmd = isStaticString(argExpr);
    if (staticCmd !== null) {
      if (checkEmbeddedCommand !== undefined) {
        diagnostics.push(...checkEmbeddedCommand(staticCmd, span));
      }
      return;
    }
    if (allowDynamicShell) {
      return;
    }
    diagnostics.push({
      code: "E104",
      severity: "error",
      span,
      message: "dynamic shell command cannot be statically verified",
      snippet: snippetText,
      fix: "pass a static command string literal or use typed primitives",
      repro: makeRepro("E104"),
    });
  };

  const inspectCall = (node: ts.CallExpression): void => {
    const name = getCallCalleeName(node.expression);
    if (
      name === "Bun.sleep" ||
      name === "Bun.sleepSync" ||
      name === "Atomics.wait" ||
      (mode === "codemode" && name === "sleep")
    ) {
      diagnostics.push({
        code: "E101",
        severity: "error",
        span: nodeToSpan(sf, node),
        message: `blind sleep call '${name}' is forbidden`,
        snippet: node.getText(sf),
        fix: "wait on deterministic readiness or completion event",
        repro: makeRepro("E101"),
      });
      return;
    }

    if ((name === "setTimeout" || name === "setInterval") && !suppressedTimerCalls.has(node)) {
      if (name === "setTimeout" && isAbortOnlyTimeoutCallback(node.arguments[0])) {
        return;
      }
      const delay = getNumericLiteralValue(node.arguments[1]);
      if (mode === "codemode") {
        diagnostics.push({
          code: "E101",
          severity: "error",
          span: nodeToSpan(sf, node),
          message: `timer delay '${name}' is forbidden in codemode`,
          snippet: node.getText(sf),
          fix: "use deterministic awaitable event primitives",
          repro: makeRepro("E101"),
        });
      } else if (delay !== null && delay >= 500) {
        diagnostics.push({
          code: "W404",
          severity: "warn",
          span: nodeToSpan(sf, node),
          message: `suspicious ${delay}ms timer delay in '${name}'`,
          snippet: node.getText(sf),
          fix: "prefer event-driven synchronization or suppress with '// cm-next[W404]: <reason>'",
          repro: makeRepro("W404"),
        });
      }
      return;
    }

    if (mode !== "codemode") return;

    if (isShellCalleeExpression(node.expression)) {
      const cmdArg = extractShellCommandArg(node.arguments[0]);
      reportShellEscape(node, cmdArg, node.getText(sf));
    } else if (checkEmbeddedPathWrite !== undefined && isToolsPathWriteCallee(node.expression)) {
      const pathArg = extractPathArg(node.arguments[0]);
      const staticPath = pathArg !== undefined ? isStaticString(pathArg) : null;
      if (staticPath !== null && staticPath.trim().length > 0) {
        diagnostics.push(...checkEmbeddedPathWrite(staticPath, nodeToSpan(sf, node)));
      }
    } else if (
      name === "Bun.spawn" ||
      name === "Bun.spawnSync" ||
      name === "spawn" ||
      name === "spawnSync"
    ) {
      const firstArg = node.arguments[0];
      if (firstArg === undefined) return;
      const unwrapped = unwrapParens(firstArg);
      if (ts.isArrayLiteralExpression(unwrapped)) {
        const binExpr = unwrapped.elements[0];
        const binName = binExpr !== undefined ? isStaticString(binExpr) : null;
        if (binName === "sh" || binName === "bash" || binName === "zsh") {
          const cIdx = unwrapped.elements.findIndex((el) => isStaticString(el) === "-c");
          const cmdArg = cIdx >= 0 ? unwrapped.elements[cIdx + 1] : undefined;
          reportShellEscape(node, cmdArg, node.getText(sf));
        }
      } else {
        const binName = isStaticString(firstArg);
        if (binName === "sh" || binName === "bash" || binName === "zsh") {
          reportShellEscape(node, undefined, node.getText(sf));
        }
      }
    }
  };

  const visit = (node: ts.Node): void => {
    if (mode === "file" && ts.isCatchClause(node) && node.block.statements.length === 0) {
      diagnostics.push({
        code: "E401",
        severity: "error",
        span: nodeToSpan(sf, node),
        message: "empty catch block swallows errors silently",
        snippet: node.getText(sf),
        fix: "handle or rethrow the error, or suppress with '// cm-next[E401]: <reason>'",
        repro: makeRepro("E401"),
      });
    }

    if (
      mode === "file" &&
      ((ts.isAsExpression(node) && node.type.kind === ts.SyntaxKind.AnyKeyword) ||
        (ts.isTypeAssertionExpression(node) && node.type.kind === ts.SyntaxKind.AnyKeyword))
    ) {
      diagnostics.push({
        code: "E402",
        severity: "error",
        span: nodeToSpan(sf, node),
        message: "unsafe 'as any' type assertion",
        snippet: node.getText(sf),
        fix: "use a type guard or narrow interface, or suppress with '// cm-next[E402]: <reason>'",
        repro: makeRepro("E402"),
      });
    }

    if (ts.isAwaitExpression(node)) {
      const inner = unwrapParens(node.expression);
      if (
        ts.isNewExpression(inner) &&
        ts.isIdentifier(inner.expression) &&
        inner.expression.text === "Promise"
      ) {
        const timerCall = containsCallTo(inner, TIMER_NAMES);
        if (timerCall !== null) {
          suppressedTimerCalls.add(timerCall);
          diagnostics.push({
            code: "E101",
            severity: "error",
            span: nodeToSpan(sf, node),
            message: "blind promise timer wait is forbidden",
            snippet: node.getText(sf),
            fix: "await an explicit readiness event or condition instead of sleeping",
            repro: makeRepro("E101"),
          });
        }
      }
    }

    if (
      (ts.isWhileStatement(node) || ts.isDoStatement(node)) &&
      containsCallTo(node.expression, TIME_CLOCK_NAMES) !== null
    ) {
      diagnostics.push({
        code: "E101",
        severity: "error",
        span: nodeToSpan(sf, node),
        message: "busy-wait polling loop on wall clock",
        snippet: node.expression.getText(sf),
        fix: "use event/promise notification instead of spinning on clock",
        repro: makeRepro("E101"),
      });
    }

    if (ts.isCallExpression(node)) inspectCall(node);

    if (mode === "codemode" && ts.isTaggedTemplateExpression(node)) {
      const tagName = getCallCalleeName(node.tag);
      if (tagName === "$" || tagName === "Bun.$") {
        const span = nodeToSpan(sf, node);
        const snippetText = node.getText(sf);
        if (forbidShell) {
          diagnostics.push({
            code: "E105",
            severity: "error",
            span,
            message: "shell template literal is forbidden when codemode.forbidShell is enabled",
            snippet: snippetText,
            fix: "use typed runtime primitives instead of shell templates",
            repro: makeRepro("E105"),
          });
        } else if (ts.isNoSubstitutionTemplateLiteral(node.template)) {
          if (checkEmbeddedCommand !== undefined) {
            diagnostics.push(...checkEmbeddedCommand(node.template.text, span));
          }
        } else if (!allowDynamicShell) {
          diagnostics.push({
            code: "E104",
            severity: "error",
            span,
            message: "interpolated shell template literal cannot be statically verified",
            snippet: snippetText,
            fix: "avoid dynamic interpolation in shell templates or use typed primitives",
            repro: makeRepro("E104"),
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return diagnostics;
}
