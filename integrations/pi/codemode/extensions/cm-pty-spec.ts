export const CM_PTY_ACTIONS = [
  "open",
  "send",
  "key",
  "read",
  "screen",
  "resize",
  "interrupt",
  "log",
  "repro",
  "status",
  "list",
  "close",
] as const;

export type CmPtyAction = (typeof CM_PTY_ACTIONS)[number];

export const CM_PTY_PROFILES = [
  "auto",
  "gdb",
  "lldb",
  "pwndbg",
  "gef",
  "r2",
  "python",
  "tui",
  "raw",
] as const;

export type CmPtyProfile = (typeof CM_PTY_PROFILES)[number];

export const CM_PTY_DESCRIPTION = [
  JSON.stringify({
    id: "cm_pty.use",
    level: "MUST",
    rule: "Use tools.cm_pty ONLY for persistent debuggers/REPLs/2D TUIs (never -batch/static tools); open/send/key block until prompt/settle and return r.output directly; MUST NOT call read when state=ready unless expect is set.",
  }),
  JSON.stringify({
    id: "cm_pty.sig",
    level: "MUST",
    profiles: "auto|gdb|lldb|pwndbg|gef|r2|python|tui|raw",
    actions:
      "open(argv,id?,profile?,cwd?,prompt?,withInit?,timeoutMs?,idleMs?,maxLines?,maxBytes?,focusPane?) | send(id,command,expect?,timeoutMs?,idleMs?,maxLines?,maxBytes?,focusPane?,full?) | key(id,keys,timeoutMs?,idleMs?,maxLines?,maxBytes?,focusPane?,full?) | read(id,expect?,timeoutMs?,idleMs?,maxLines?,maxBytes?,focusPane?,full?) | screen(id,pane?,lines?,full?,rawGrid?) | resize(id,cols,rows) | interrupt(id,timeoutMs?,idleMs?) | log(id,lines?,tail?) | repro(id) | status(id) | list() | close(id|all)",
  }),
  JSON.stringify({
    id: "cm_pty.batch",
    level: "SHOULD",
    rule: "Execute independent PTY sessions concurrently via Promise.all and batch multi-line stream commands in a single send call; call close when finished.",
  }),
].join("\n");

export interface CmPtyInput {
  readonly action: CmPtyAction;
  readonly id?: string | undefined;
  readonly profile?: CmPtyProfile | undefined;
  readonly cwd?: string | undefined;
  readonly argv?: readonly string[] | undefined;
  readonly command?: string | undefined;
  readonly keys?: readonly string[] | undefined;
  readonly expect?: string | undefined;
  readonly prompt?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly idleMs?: number | undefined;
  readonly maxLines?: number | undefined;
  readonly maxBytes?: number | undefined;
  readonly focusPane?: number | undefined;
  readonly pane?: number | undefined;
  readonly cols?: number | undefined;
  readonly rows?: number | undefined;
  readonly lines?: string | undefined;
  readonly tail?: number | undefined;
  readonly full?: boolean | undefined;
  readonly rawGrid?: boolean | undefined;
  readonly withInit?: boolean | undefined;
  readonly all?: boolean | undefined;
}

export interface CmPtyStructured {
  readonly ok: boolean;
  readonly action: string;
  readonly id?: string | undefined;
  readonly profile?: string | undefined;
  readonly state?: string | undefined;
  readonly mode?: string | undefined;
  readonly seq?: number | undefined;
  readonly elapsedMs?: number | undefined;
  readonly deltaLines?: number | undefined;
  readonly totalLines?: number | undefined;
  readonly truncated?: boolean | undefined;
  readonly omittedLines?: number | undefined;
  readonly timedOut?: boolean | undefined;
  readonly exitCode?: number | null | undefined;
  readonly logCommand?: string | null | undefined;
  readonly output?: string | undefined;
  readonly startLine?: number | undefined;
  readonly endLine?: number | undefined;
  readonly cols?: number | undefined;
  readonly rows?: number | undefined;
  readonly panes?: number | undefined;
  readonly pid?: number | undefined;
  readonly cwd?: string | undefined;
  readonly command?: readonly string[] | undefined;
  readonly logPath?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly lastActivityAt?: string | undefined;
  readonly closedIds?: readonly string[] | undefined;
  readonly sessions?: readonly unknown[] | undefined;
  readonly script?: string | undefined;
  readonly error?: string | undefined;
  readonly fix?: string | undefined;
}

export type FieldValidator = (v: unknown) => boolean;

const isStr: FieldValidator = (v) => typeof v === "string";
const isInt: FieldValidator = (v) => typeof v === "number" && Number.isInteger(v);
const isNum: FieldValidator = (v) => typeof v === "number" && Number.isFinite(v);
const isBool: FieldValidator = (v) => typeof v === "boolean";
const isStrArr: FieldValidator = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
const isAnyArr: FieldValidator = (v) => Array.isArray(v);
const isIntOrNull: FieldValidator = (v) => v === null || isInt(v);
const isStrOrNull: FieldValidator = (v) => v === null || isStr(v);

const ACTION_SET: ReadonlySet<string> = new Set(CM_PTY_ACTIONS);
const PROFILE_SET: ReadonlySet<string> = new Set(CM_PTY_PROFILES);

export const CM_PTY_INPUT_VALIDATORS: Readonly<Record<string, FieldValidator>> = {
  action: (v) => typeof v === "string" && ACTION_SET.has(v),
  id: isStr,
  profile: (v) => typeof v === "string" && PROFILE_SET.has(v),
  cwd: isStr,
  argv: isStrArr,
  command: isStr,
  keys: isStrArr,
  expect: isStr,
  prompt: isStr,
  timeoutMs: isInt,
  idleMs: isInt,
  maxLines: isInt,
  maxBytes: isInt,
  focusPane: isInt,
  pane: isInt,
  cols: isInt,
  rows: isInt,
  lines: isStr,
  tail: isInt,
  full: isBool,
  rawGrid: isBool,
  withInit: isBool,
  all: isBool,
};

export const CM_PTY_OUTPUT_VALIDATORS: Readonly<Record<string, FieldValidator>> = {
  ok: isBool,
  action: isStr,
  id: isStr,
  profile: isStr,
  state: isStr,
  mode: isStr,
  seq: isInt,
  elapsedMs: isNum,
  deltaLines: isInt,
  totalLines: isInt,
  truncated: isBool,
  omittedLines: isInt,
  timedOut: isBool,
  exitCode: isIntOrNull,
  logCommand: isStrOrNull,
  output: isStr,
  startLine: isInt,
  endLine: isInt,
  cols: isInt,
  rows: isInt,
  panes: isInt,
  pid: isInt,
  cwd: isStr,
  command: isStrArr,
  logPath: isStr,
  createdAt: isStr,
  lastActivityAt: isStr,
  closedIds: isStrArr,
  sessions: isAnyArr,
  script: isStr,
  error: isStr,
  fix: isStr,
};

export function validateCmPtyInputSchema(val: unknown): val is CmPtyInput {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return false;
  const rec = val as Record<string, unknown>;
  if (!CM_PTY_INPUT_VALIDATORS.action?.(rec.action)) return false;
  for (const [k, v] of Object.entries(rec)) {
    const validator = CM_PTY_INPUT_VALIDATORS[k];
    if (validator === undefined) return false;
    if (v !== undefined && !validator(v)) return false;
  }
  return true;
}

export function validateCmPtyOutputSchema(val: unknown): val is CmPtyStructured {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return false;
  const rec = val as Record<string, unknown>;
  if (typeof rec.ok !== "boolean" || typeof rec.action !== "string") return false;
  for (const [k, v] of Object.entries(rec)) {
    const validator = CM_PTY_OUTPUT_VALIDATORS[k];
    if (validator === undefined) return false;
    if (v !== undefined && !validator(v)) return false;
  }
  return true;
}

export const ALLOWED_PARAMS_BY_ACTION: Readonly<Record<CmPtyAction, ReadonlySet<string>>> = {
  open: new Set([
    "action",
    "argv",
    "id",
    "profile",
    "cwd",
    "prompt",
    "withInit",
    "timeoutMs",
    "idleMs",
    "maxLines",
    "maxBytes",
    "focusPane",
  ]),
  send: new Set([
    "action",
    "id",
    "command",
    "expect",
    "timeoutMs",
    "idleMs",
    "maxLines",
    "maxBytes",
    "focusPane",
    "full",
  ]),
  key: new Set([
    "action",
    "id",
    "keys",
    "timeoutMs",
    "idleMs",
    "maxLines",
    "maxBytes",
    "focusPane",
    "full",
  ]),
  read: new Set([
    "action",
    "id",
    "expect",
    "timeoutMs",
    "idleMs",
    "maxLines",
    "maxBytes",
    "focusPane",
    "full",
  ]),
  screen: new Set(["action", "id", "pane", "lines", "full", "rawGrid"]),
  resize: new Set(["action", "id", "cols", "rows"]),
  interrupt: new Set(["action", "id", "timeoutMs", "idleMs"]),
  log: new Set(["action", "id", "lines", "tail"]),
  repro: new Set(["action", "id"]),
  status: new Set(["action", "id"]),
  list: new Set(["action"]),
  close: new Set(["action", "id", "all"]),
};
