export type ToolPriorityModeLike = "auto" | "static" | "off";

export interface ToolAvailability {
  has(tool: string): boolean;
}

export type ToolAvailabilityOverride = ToolAvailability | ReadonlySet<string>;

let cachedPathEnv: string | null = null;
const cachedHostTools = new Map<string, boolean>();

function resetCacheIfPathChanged(currentPath: string): void {
  if (cachedPathEnv !== currentPath) {
    cachedPathEnv = currentPath;
    cachedHostTools.clear();
  }
}

function probeHostBinary(tool: string, pathEnv: string): boolean {
  try {
    return Bun.which(tool, { PATH: pathEnv }) !== null;
  } catch (err) {
    // Fail closed (absent) if Bun.which throws on restricted PATH entries
    void err;
    return false;
  }
}

export function createSetToolAvailability(tools: Iterable<string>): ToolAvailability {
  const available = new Set<string>(tools);
  return {
    has: (tool: string): boolean => available.has(tool),
  };
}

export function createStaticToolAvailability(): ToolAvailability {
  return {
    has: (): boolean => true,
  };
}

export function createHostToolAvailability(): ToolAvailability {
  return {
    has: (tool: string): boolean => {
      const currentPath = process.env.PATH ?? "";
      resetCacheIfPathChanged(currentPath);
      const hit = cachedHostTools.get(tool);
      if (hit !== undefined) {
        return hit;
      }
      const found = probeHostBinary(tool, currentPath);
      cachedHostTools.set(tool, found);
      return found;
    },
  };
}

export function resolveToolAvailability(
  mode: ToolPriorityModeLike,
  override?: ToolAvailabilityOverride,
): ToolAvailability {
  if (override !== undefined) {
    return override;
  }
  if (mode === "static") {
    return createStaticToolAvailability();
  }
  return createHostToolAvailability();
}
