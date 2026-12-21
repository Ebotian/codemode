import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import {
  ALLOWED_PARAMS_BY_ACTION,
  buildDaemonPayload,
  CM_PTY_ACTIONS,
  CM_PTY_DESCRIPTION,
  CM_PTY_INPUT_VALIDATORS,
  CM_PTY_OUTPUT_VALIDATORS,
  CM_PTY_PROFILES,
  type CmPtyAction,
  type CmPtyInput,
  validateCmPtyInputSchema,
  validateCmPtyOutputSchema,
} from "../integrations/pi/codemode/extensions/cm-pty-core.ts";
import { validateJsonlRfc2119 } from "./verify-pi-live.ts";

export const ROOT_DIR = path.resolve(import.meta.dir, "..");

export function assert(cond: boolean, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`verify-declarations: ${msg}`);
  }
}

interface ParsedActionSig {
  readonly action: CmPtyAction;
  readonly required: readonly string[];
  readonly optional: readonly string[];
  readonly xorPairs: readonly (readonly [string, string])[];
  readonly allAllowed: ReadonlySet<string>;
}

function parseTypeboxSchemaAst(): {
  readonly actions: readonly string[];
  readonly profiles: readonly string[];
  readonly inputKeys: readonly string[];
  readonly outputKeys: readonly string[];
  readonly inputClosed: boolean;
  readonly outputClosed: boolean;
} {
  const schemaPath = path.join(ROOT_DIR, "integrations/pi/codemode/extensions/cm-tools-schema.ts");
  const src = readFileSync(schemaPath, "utf8");
  const sf = ts.createSourceFile(schemaPath, src, ts.ScriptTarget.Latest, true);

  let actions: string[] = [];
  let profiles: string[] = [];
  let inputKeys: string[] = [];
  let outputKeys: string[] = [];
  let inputClosed = false;
  let outputClosed = false;

  const extractUnionLiterals = (init: ts.Expression): string[] => {
    if (!ts.isCallExpression(init) || !ts.isArrayLiteralExpression(init.arguments[0] ?? init)) {
      return [];
    }
    const arr = init.arguments[0];
    if (arr === undefined || !ts.isArrayLiteralExpression(arr)) return [];
    const out: string[] = [];
    for (const elem of arr.elements) {
      if (ts.isCallExpression(elem) && elem.arguments[0] && ts.isStringLiteral(elem.arguments[0])) {
        out.push(elem.arguments[0].text);
      }
    }
    return out;
  };

  const extractObjectSchema = (
    init: ts.Expression,
  ): { readonly keys: string[]; readonly closed: boolean } => {
    if (!ts.isCallExpression(init)) return { keys: [], closed: false };
    const propsArg = init.arguments[0];
    const optsArg = init.arguments[1];
    const keys: string[] = [];
    if (propsArg !== undefined && ts.isObjectLiteralExpression(propsArg)) {
      for (const prop of propsArg.properties) {
        if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
          keys.push(prop.name.text);
        }
      }
    }
    let closed = false;
    if (optsArg !== undefined && ts.isObjectLiteralExpression(optsArg)) {
      for (const prop of optsArg.properties) {
        if (
          ts.isPropertyAssignment(prop) &&
          ts.isIdentifier(prop.name) &&
          prop.name.text === "additionalProperties" &&
          prop.initializer.kind === ts.SyntaxKind.FalseKeyword
        ) {
          closed = true;
        }
      }
    }
    return { keys, closed };
  };

  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) continue;
      const name = decl.name.text;
      if (name === "cmPtyActionSchema") actions = extractUnionLiterals(decl.initializer);
      else if (name === "cmPtyProfileSchema") profiles = extractUnionLiterals(decl.initializer);
      else if (name === "cmPtyParamsSchema") {
        const res = extractObjectSchema(decl.initializer);
        inputKeys = res.keys;
        inputClosed = res.closed;
      } else if (name === "cmPtyOutputSchema") {
        const res = extractObjectSchema(decl.initializer);
        outputKeys = res.keys;
        outputClosed = res.closed;
      }
    }
  }

  return { actions, profiles, inputKeys, outputKeys, inputClosed, outputClosed };
}

function parseCmPtyDescriptionVerbatim(): {
  readonly actions: ReadonlyMap<string, ParsedActionSig>;
} {
  const descCheck = validateJsonlRfc2119(CM_PTY_DESCRIPTION);
  assert(descCheck.ok, `invalid CM_PTY_DESCRIPTION JSONL+RFC2119: ${descCheck.error ?? "unknown"}`);
  const rows = CM_PTY_DESCRIPTION.split("\n").map(
    (line) => JSON.parse(line) as Record<string, unknown>,
  );
  const sigRow = rows.find((r) => r.id === "cm_pty.sig");
  if (sigRow === undefined || typeof sigRow.rule !== "string") {
    throw new Error("Missing cm_pty.sig JSONL row with rule");
  }
  assert(
    sigRow.profiles === undefined && sigRow.actions === undefined,
    `cm_pty.sig must not carry duplicate profiles/actions fields: ${JSON.stringify(sigRow)}`,
  );

  const actions = new Map<string, ParsedActionSig>();
  const ruleParts = sigRow.rule.split(";").map((s) => s.trim());
  const mainSig = ruleParts[0] ?? "";
  const macros = new Map<string, readonly string[]>();
  const usedMacros = new Set<string>();
  for (let i = 1; i < ruleParts.length; i++) {
    const def = ruleParts[i] ?? "";
    const dm = /^(\*[a-zA-Z][a-zA-Z0-9_]*)=(.+)$/.exec(def);
    assert(dm !== null, `Malformed macro definition in cm_pty.sig: ${def}`);
    const macroName = dm[1] ?? "";
    const macroItems = (dm[2] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    assert(!macros.has(macroName), `Duplicate macro in cm_pty.sig: ${macroName}`);
    assert(macroItems.length > 0, `Empty macro in cm_pty.sig: ${macroName}`);
    macros.set(macroName, macroItems);
  }

  for (const token of mainSig.split(" | ")) {
    const m = /^([a-z]+)\(([^)]*)\)$/.exec(token.trim());
    if (m === null) {
      throw new Error(`Malformed action prototype in cm_pty.sig: ${token}`);
    }
    const actionName = m[1] as CmPtyAction;
    const rawParams = (m[2] ?? "").trim();
    const required: string[] = [];
    const optional: string[] = [];
    const xorPairs: Array<readonly [string, string]> = [];
    const allAllowed = new Set<string>(["action"]);

    if (rawParams.length > 0) {
      const expandedItems: string[] = [];
      for (const item of rawParams.split(",")) {
        const clean = item.trim();
        if (clean.startsWith("*")) {
          const macroItems = macros.get(clean);
          assert(macroItems !== undefined, `Unknown macro '${clean}' in cm_pty.sig`);
          usedMacros.add(clean);
          expandedItems.push(...macroItems);
        } else {
          expandedItems.push(clean);
        }
      }
      for (const clean of expandedItems) {
        if (clean.includes("|")) {
          const parts = clean.split("|").map((s) => s.trim());
          const p0 = parts[0] ?? "";
          const p1 = parts[1] ?? "";
          assert(
            parts.length === 2 && p0.length > 0 && p1.length > 0,
            `Invalid xor spec: ${clean}`,
          );
          xorPairs.push([p0, p1]);
          allAllowed.add(p0);
          allAllowed.add(p1);
        } else if (clean.endsWith("?")) {
          const p = clean.slice(0, -1);
          optional.push(p);
          allAllowed.add(p);
        } else {
          required.push(clean);
          allAllowed.add(clean);
        }
      }
    }
    assert(!actions.has(actionName), `Duplicate action in cm_pty.sig: ${actionName}`);
    actions.set(actionName, { action: actionName, required, optional, xorPairs, allAllowed });
  }
  for (const macroName of macros.keys()) {
    assert(usedMacros.has(macroName), `Unused macro '${macroName}' in cm_pty.sig`);
  }

  return { actions };
}

function sampleParamValue(param: string): unknown {
  switch (param) {
    case "id":
      return "s1";
    case "profile":
      return "python";
    case "cwd":
      return os.tmpdir();
    case "argv":
      return ["python3", "-i"];
    case "command":
      return "1 + 1";
    case "keys":
      return ["Enter"];
    case "expect":
    case "prompt":
      return ">>>";
    case "timeoutMs":
      return 3000;
    case "idleMs":
      return 120;
    case "maxLines":
      return 50;
    case "maxBytes":
      return 4096;
    case "focusPane":
    case "pane":
      return 0;
    case "cols":
      return 100;
    case "rows":
      return 30;
    case "lines":
      return "1-10";
    case "tail":
      return 10;
    case "full":
    case "rawGrid":
    case "withInit":
    case "all":
      return true;
    default:
      throw new Error(`No sample value defined for schema parameter '${param}'`);
  }
}

export function verifyCmPtyInputBijection(): number {
  const sampleCwd = os.tmpdir();
  const tb = parseTypeboxSchemaAst();
  const parsed = parseCmPtyDescriptionVerbatim();

  assert(
    tb.inputClosed && tb.outputClosed,
    "TypeBox schemas must enforce additionalProperties: false",
  );
  assert(
    JSON.stringify(CM_PTY_PROFILES) === JSON.stringify(tb.profiles),
    "Profile enum mismatch between CM_PTY_PROFILES and TypeBox cmPtyProfileSchema",
  );
  assert(
    JSON.stringify([...parsed.actions.keys()].sort()) ===
      JSON.stringify([...CM_PTY_ACTIONS].sort()) &&
      JSON.stringify([...parsed.actions.keys()].sort()) === JSON.stringify([...tb.actions].sort()),
    "Action enum mismatch across cm_pty.sig, CM_PTY_ACTIONS, and TypeBox cmPtyActionSchema",
  );

  const coreInputKeys = Object.keys(CM_PTY_INPUT_VALIDATORS).sort();
  const coreOutputKeys = Object.keys(CM_PTY_OUTPUT_VALIDATORS).sort();
  assert(
    JSON.stringify(coreInputKeys) === JSON.stringify([...tb.inputKeys].sort()),
    "Input property mismatch between cm-pty-core.ts and TypeBox cmPtyParamsSchema",
  );
  assert(
    JSON.stringify(coreOutputKeys) === JSON.stringify([...tb.outputKeys].sort()),
    "Output property mismatch between cm-pty-core.ts and TypeBox cmPtyOutputSchema",
  );

  const unionDeclaredProps = new Set<string>(["action"]);
  for (const sig of parsed.actions.values()) {
    for (const p of sig.allAllowed) unionDeclaredProps.add(p);
    assert(
      JSON.stringify([...sig.allAllowed].sort()) ===
        JSON.stringify([...ALLOWED_PARAMS_BY_ACTION[sig.action]].sort()),
      `Allowed param set mismatch on action '${sig.action}'`,
    );
  }
  assert(
    JSON.stringify([...unionDeclaredProps].sort()) === JSON.stringify(coreInputKeys),
    "Union of declared parameters in cm_pty.sig does not match cmPtyParamsSchema keys",
  );
  assert(
    !validateCmPtyInputSchema({ action: "list", extraUndeclaredParam: 123 }),
    "Input validator must reject undeclared extra properties",
  );
  assert(
    !validateCmPtyOutputSchema({ ok: true, action: "list", extraUndeclaredField: 123 }),
    "Output validator must reject undeclared extra properties",
  );
  assert(
    !buildDaemonPayload({ action: "open", argv: ["python3", "-i"], cwd: "   " }, sampleCwd).ok,
    "open must reject whitespace-only cwd",
  );
  assert(
    buildDaemonPayload({ action: "open", argv: ["gdb"], cols: 200, rows: 50 }, sampleCwd).ok,
    "open must accept positive cols/rows",
  );
  assert(
    !buildDaemonPayload({ action: "open", argv: ["gdb"], cols: 0 }, sampleCwd).ok,
    "open must reject cols=0",
  );
  assert(
    !buildDaemonPayload({ action: "open", argv: ["gdb"], rows: -5 }, sampleCwd).ok,
    "open must reject negative rows",
  );
  assert(
    !buildDaemonPayload({ action: "send", id: "s1", command: "ls", cols: 200 }, sampleCwd).ok,
    "send must reject cols",
  );
  assert(
    !buildDaemonPayload({ action: "resize", id: "s1", cols: 0, rows: 24 }, sampleCwd).ok,
    "resize must reject cols=0",
  );

  const nonActionParams = coreInputKeys.filter((k) => k !== "action");
  let pairChecks = 0;

  for (const sig of parsed.actions.values()) {
    if (sig.xorPairs.length > 0) {
      assert(!buildDaemonPayload({ action: sig.action }, sampleCwd).ok, "close() empty must fail");
      assert(
        !buildDaemonPayload({ action: sig.action, id: "s1", all: true }, sampleCwd).ok,
        "close(id+all) both set must fail",
      );
      assert(
        buildDaemonPayload({ action: sig.action, id: "s1" }, sampleCwd).ok,
        "close(id) must pass",
      );
      assert(
        buildDaemonPayload({ action: sig.action, all: true }, sampleCwd).ok,
        "close(all) must pass",
      );
      for (const p of nonActionParams) {
        if (sig.allAllowed.has(p)) continue;
        const candidate: Record<string, unknown> = {
          action: sig.action,
          id: "s1",
          [p]: sampleParamValue(p),
        };
        assert(validateCmPtyInputSchema(candidate), `Input validator rejected ${p}`);
        assert(
          !buildDaemonPayload(candidate, sampleCwd).ok,
          `Action '${sig.action}' accepted undeclared param '${p}'`,
        );
        pairChecks++;
      }
      pairChecks += 2;
      continue;
    }

    const minValid: Record<string, unknown> = { action: sig.action };
    for (const reqParam of sig.required) {
      minValid[reqParam] = sampleParamValue(reqParam);
    }
    assert(
      validateCmPtyInputSchema(minValid),
      `Minimal payload failed input schema: ${sig.action}`,
    );
    assert(
      buildDaemonPayload(minValid, sampleCwd).ok,
      `Minimal payload failed build: ${sig.action}`,
    );

    for (const reqParam of sig.required) {
      const missingOne: Record<string, unknown> = { ...minValid };
      delete missingOne[reqParam];
      assert(
        !buildDaemonPayload(missingOne as unknown as CmPtyInput, sampleCwd).ok,
        `Action '${sig.action}' succeeded without required '${reqParam}'`,
      );
      pairChecks++;
    }

    for (const p of nonActionParams) {
      const withParam: Record<string, unknown> = { ...minValid, [p]: sampleParamValue(p) };
      assert(validateCmPtyInputSchema(withParam), `Schema failed on '${p}'`);
      const res = buildDaemonPayload(withParam, sampleCwd);
      if (sig.allAllowed.has(p)) {
        assert(res.ok, `Action '${sig.action}' rejected declared parameter '${p}'`);
      } else {
        assert(!res.ok, `Action '${sig.action}' accepted undeclared parameter '${p}'`);
      }
      pairChecks++;
    }
  }

  return pairChecks;
}
