// Minimal ambient module declaration so root `tsc --noEmit` typechecks
// `scripts/verify/pi/autofix-oracles.ts` -> `integrations/pi/codemode/src/gate/handlers.ts`
// without modifying `@RO` tsconfig.json or requiring the Pi host package in devDependencies.
declare module "@earendil-works/pi-coding-agent" {
  export interface ExtensionContext {
    readonly cwd: string;
    readonly hasUI: boolean;
    readonly ui: {
      notify(message: string, level: "info" | "warning" | "error"): void;
    };
    readonly sessionManager: {
      getBranch(): readonly {
        readonly type: string;
        readonly customType?: string;
        readonly data?: unknown;
      }[];
    };
  }

  export interface ExtensionAPI {
    getFlag(name: string): string | boolean | undefined;
    registerFlag(
      name: string,
      opts: { description: string; type: "string" | "boolean"; default: string | boolean },
    ): void;
    registerCommand(
      name: string,
      opts: {
        description: string;
        handler: (rawArgs: string, ctx: ExtensionContext) => Promise<void> | void;
      },
    ): void;
    appendEntry(type: string, data: unknown): void;
    on(event: string, handler: (...args: readonly unknown[]) => unknown): void;
  }

  export interface ToolCallEvent {
    readonly toolName: string;
    readonly toolCallId?: string;
    readonly parentToolCallId?: string;
    readonly input?: Record<string, unknown>;
  }

  export interface ToolResultEvent {
    readonly toolName: string;
    readonly toolCallId?: string;
    readonly content: readonly { readonly type: string; readonly text?: string }[];
    readonly details?: unknown;
    readonly structuredContent?: unknown;
  }
}
