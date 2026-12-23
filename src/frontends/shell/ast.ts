import type { SourceSpan } from "../../core/diagnostics/diagnostic.ts";

export interface CommandSubst {
  readonly raw: string;
  readonly span: SourceSpan;
}

export interface Word {
  readonly raw: string;
  readonly value: string;
  readonly dynamic: boolean;
  readonly quoted: boolean;
  readonly canBeAssignment: boolean;
  readonly span: SourceSpan;
  readonly substs: readonly CommandSubst[];
}

export type RedirectOp =
  ">" | ">>" | ">|" | "<" | "<>" | "<<" | "<<-" | "<<<" | "&>" | "&>>" | ">&" | "<&";

export interface Redirect {
  readonly op: RedirectOp;
  readonly fd?: number;
  readonly target: Word;
  readonly heredocBody?: string;
  readonly heredocSpan?: SourceSpan;
  readonly span: SourceSpan;
}

export interface Assignment {
  readonly name: string;
  readonly value: string;
  readonly dynamic: boolean;
  readonly span: SourceSpan;
}

export interface SimpleCommand {
  readonly kind: "simple";
  readonly assignments: readonly Assignment[];
  readonly words: readonly Word[];
  readonly redirects: readonly Redirect[];
  readonly span: SourceSpan;
}

export interface Pipeline {
  readonly kind: "pipeline";
  readonly negated: boolean;
  readonly commands: readonly ShellNode[];
  readonly pipeOps: readonly ("|" | "|&")[];
  readonly span: SourceSpan;
}

export type ListOp = "&&" | "||" | ";" | "&" | "\n";

export interface ListItem {
  readonly node: ShellNode;
  readonly op?: ListOp;
}

export interface List {
  readonly kind: "list";
  readonly items: readonly ListItem[];
  readonly span: SourceSpan;
}

export type CompoundKind =
  "for" | "while" | "until" | "if" | "case" | "subshell" | "group" | "function";

export interface Compound {
  readonly kind: "compound";
  readonly construct: CompoundKind;
  readonly headerWords: readonly Word[];
  readonly body: readonly ShellNode[];
  readonly redirects: readonly Redirect[];
  readonly span: SourceSpan;
}

export type ShellNode = SimpleCommand | Pipeline | List | Compound;

export interface ShellComment {
  readonly text: string;
  readonly standalone: boolean;
  readonly span: SourceSpan;
}

export interface ParseIssue {
  readonly code: "E004";
  readonly message: string;
  readonly span: SourceSpan;
  readonly snippet: string;
}

export interface ParseResult {
  readonly root: ShellNode | null;
  readonly issues: readonly ParseIssue[];
  readonly comments: readonly ShellComment[];
}
