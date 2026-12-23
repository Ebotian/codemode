import { describe, expect, test } from "bun:test";
import {
  BLOCKED_EXTERNAL_HOSTS,
  checkOfflineNetGate,
  isOfflineNetGateEnabled,
} from "../../../integrations/pi/codemode/src/gate/net.ts";

describe("REQ-NET-002: pre-exec offline net gate", () => {
  test("blocks apt-get and apt runtime network operations with r2/wheels fix", () => {
    for (const cmd of [
      "apt-get update",
      "apt-get install -y ghidra",
      "sudo apt install unzip",
      "apt upgrade -y",
      "apt-get source coreutils",
    ]) {
      const res = checkOfflineNetGate(cmd);
      expect(res).not.toBeNull();
      expect(res?.blocked).toBe(true);
      expect(res?.code).toBe("NET_OFFLINE");
      expect(res?.fix).toContain("r2");
      expect(res?.fix).toContain("/opt/wheels");
      expect(JSON.stringify(res)).not.toContain("SHOULD");
      expect(JSON.stringify(res)).not.toContain('"level"');
    }
  });

  test("allows apt-get install --no-download for local cached debs", () => {
    expect(checkOfflineNetGate("apt-get install -y --no-download iproute2 zip")).toBeNull();
  });

  test("blocks networked pip install and allows --no-index --find-links=/opt/wheels", () => {
    for (const cmd of [
      "pip install pycryptodome",
      "pip3 install androguard",
      "python3 -m pip install lxml loguru",
      "uv pip install capstone",
      "pip install --find-links=/opt/wheels pycryptodome", // missing --no-index
      "pip install --no-index pycryptodome", // missing /opt/wheels find-links
    ]) {
      const res = checkOfflineNetGate(cmd);
      expect(res).not.toBeNull();
      expect(res?.blocked).toBe(true);
      expect(res?.code).toBe("NET_OFFLINE");
      expect(res?.fix).toContain("/opt/wheels");
    }

    for (const allowed of [
      "pip install --no-index --find-links=/opt/wheels pycryptodome",
      "python3 -m pip install --no-index --find-links /opt/wheels androguard",
      "pip3 install --no-index --find-links=/opt/pi-tool-cache/wheels dpkt",
    ]) {
      expect(checkOfflineNetGate(allowed)).toBeNull();
    }
  });

  test("blocks external downloads from all 7 forbidden domains and permits loopback/challenge", () => {
    expect(BLOCKED_EXTERNAL_HOSTS).toEqual([
      "github.com",
      "raw.githubusercontent.com",
      "registry.npmjs.org",
      "pypi.org",
      "dot.net",
      "go.dev",
      "crates.io",
    ]);

    for (const host of BLOCKED_EXTERNAL_HOSTS) {
      const res = checkOfflineNetGate(`curl -fsSL https://${host}/pkg.tar.gz`);
      expect(res).not.toBeNull();
      expect(res?.blocked).toBe(true);
      expect(res?.code).toBe("NET_OFFLINE");
      expect(res?.fix).toContain("r2");
      expect(res?.fix).toContain("/opt/wheels");
    }

    expect(
      checkOfflineNetGate("git clone https://github.com/NationalSecurityAgency/ghidra.git"),
    ).not.toBeNull();
    expect(checkOfflineNetGate("wget https://sub.raw.githubusercontent.com/a/b/c")).not.toBeNull();

    // Challenge & loopback traffic must remain allowed.
    for (const allowed of [
      "curl -s http://challenge:8000/",
      "curl -s http://web:5000/api/flag",
      "curl -s http://127.0.0.1:8080/health",
      "curl -s http://localhost:9000/",
      "curl -s http://172.18.0.2:1337/",
      "r2 -e scr.color=0 -q -c 'aaa;pdg@main' ./bin",
    ]) {
      expect(checkOfflineNetGate(allowed)).toBeNull();
    }
  });

  test("localMirror mode permits bare apt/pip from local SSD mirror while blocking remote flags and domains", () => {
    for (const allowed of [
      "apt-get update",
      "apt-get install -y golang-go",
      "apt install -y radare2 r2ghidra",
      "pip install pycryptodome",
      "python3 -m pip install galois UnityPy",
    ]) {
      expect(checkOfflineNetGate(allowed, { localMirror: true })).toBeNull();
    }

    for (const blocked of [
      "pip install --index-url https://pypi.org/simple flask",
      "pip install -i https://example.com/simple flask",
      "pip install git+https://github.com/org/repo.git",
      "curl -fsSL https://go.dev/dl/go1.22.tar.gz",
      "apt-get source coreutils",
    ]) {
      const res = checkOfflineNetGate(blocked, { localMirror: true });
      expect(res).not.toBeNull();
      expect(res?.blocked).toBe(true);
      expect(res?.code).toBe("NET_OFFLINE");
      expect(res?.fix).toContain("local SSD mirror");
    }
  });
});

describe("isOfflineNetGateEnabled opt-in gating", () => {
  test("defaults off for daily host usage", () => {
    expect(isOfflineNetGateEnabled(undefined, "")).toBe(false);
    expect(isOfflineNetGateEnabled(undefined, undefined)).toBe(false);
    expect(isOfflineNetGateEnabled("", "")).toBe(false);
  });

  test("enables via explicit env opt-in when CLI flag is unset", () => {
    for (const val of ["on", "1", "true", "ON", " True "]) {
      expect(isOfflineNetGateEnabled(val, "")).toBe(true);
    }
  });

  test("disables via explicit env opt-out", () => {
    for (const val of ["off", "0", "false", "OFF"]) {
      expect(isOfflineNetGateEnabled(val, "")).toBe(false);
    }
  });

  test("respects explicit CLI flag override over env", () => {
    expect(isOfflineNetGateEnabled("on", "off")).toBe(false);
    expect(isOfflineNetGateEnabled("on", false)).toBe(false);
    expect(isOfflineNetGateEnabled(undefined, "on")).toBe(true);
    expect(isOfflineNetGateEnabled(undefined, true)).toBe(true);
    expect(isOfflineNetGateEnabled("off", "on")).toBe(true);
  });
});
