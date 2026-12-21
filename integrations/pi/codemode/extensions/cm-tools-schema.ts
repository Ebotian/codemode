import { type Static, Type } from "typebox";
import { ALLOWED_PARAMS_BY_ACTION, CM_PTY_DESCRIPTION } from "./cm-pty-core.ts";

export { ALLOWED_PARAMS_BY_ACTION, CM_PTY_DESCRIPTION };

export const cmPtyActionSchema = Type.Union([
  Type.Literal("open"),
  Type.Literal("send"),
  Type.Literal("key"),
  Type.Literal("read"),
  Type.Literal("screen"),
  Type.Literal("resize"),
  Type.Literal("interrupt"),
  Type.Literal("log"),
  Type.Literal("repro"),
  Type.Literal("status"),
  Type.Literal("list"),
  Type.Literal("close"),
]);

export const cmPtyProfileSchema = Type.Union([
  Type.Literal("auto"),
  Type.Literal("gdb"),
  Type.Literal("lldb"),
  Type.Literal("pwndbg"),
  Type.Literal("gef"),
  Type.Literal("r2"),
  Type.Literal("python"),
  Type.Literal("tui"),
  Type.Literal("raw"),
]);

export const cmPtyParamsSchema = Type.Object(
  {
    action: cmPtyActionSchema,
    id: Type.Optional(Type.String()),
    profile: Type.Optional(cmPtyProfileSchema),
    cwd: Type.Optional(Type.String()),
    argv: Type.Optional(Type.Array(Type.String())),
    command: Type.Optional(Type.String()),
    keys: Type.Optional(Type.Array(Type.String())),
    expect: Type.Optional(Type.String()),
    prompt: Type.Optional(Type.String()),
    timeoutMs: Type.Optional(Type.Integer()),
    idleMs: Type.Optional(Type.Integer()),
    maxLines: Type.Optional(Type.Integer()),
    maxBytes: Type.Optional(Type.Integer()),
    focusPane: Type.Optional(Type.Integer()),
    pane: Type.Optional(Type.Integer()),
    cols: Type.Optional(Type.Integer()),
    rows: Type.Optional(Type.Integer()),
    lines: Type.Optional(Type.String()),
    tail: Type.Optional(Type.Integer()),
    full: Type.Optional(Type.Boolean()),
    rawGrid: Type.Optional(Type.Boolean()),
    withInit: Type.Optional(Type.Boolean()),
    all: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export type CmPtySchemaInput = Static<typeof cmPtyParamsSchema>;

export const cmPtyOutputSchema = Type.Object(
  {
    ok: Type.Boolean(),
    action: Type.String(),
    id: Type.Optional(Type.String()),
    profile: Type.Optional(Type.String()),
    state: Type.Optional(Type.String()),
    mode: Type.Optional(Type.String()),
    seq: Type.Optional(Type.Integer()),
    elapsedMs: Type.Optional(Type.Number()),
    deltaLines: Type.Optional(Type.Integer()),
    totalLines: Type.Optional(Type.Integer()),
    truncated: Type.Optional(Type.Boolean()),
    omittedLines: Type.Optional(Type.Integer()),
    timedOut: Type.Optional(Type.Boolean()),
    exitCode: Type.Optional(Type.Union([Type.Integer(), Type.Null()])),
    logCommand: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    output: Type.Optional(Type.String()),
    startLine: Type.Optional(Type.Integer()),
    endLine: Type.Optional(Type.Integer()),
    cols: Type.Optional(Type.Integer()),
    rows: Type.Optional(Type.Integer()),
    panes: Type.Optional(Type.Integer()),
    pid: Type.Optional(Type.Integer()),
    cwd: Type.Optional(Type.String()),
    command: Type.Optional(Type.Array(Type.String())),
    logPath: Type.Optional(Type.String()),
    createdAt: Type.Optional(Type.String()),
    lastActivityAt: Type.Optional(Type.String()),
    closedIds: Type.Optional(Type.Array(Type.String())),
    sessions: Type.Optional(Type.Array(Type.Unknown())),
    script: Type.Optional(Type.String()),
    error: Type.Optional(Type.String()),
    fix: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

export type CmPtySchemaOutput = Static<typeof cmPtyOutputSchema>;
