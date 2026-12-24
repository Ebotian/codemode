"""Common frozen cross-family mapping for both analyses."""


def arch(h):
    return {
        "claude-code": "claude",
        "qwen-code": "qwen",
        "qwen-code-dual": "qwen",
        "rsi-snapshot": "qwen",
        "harbor-spike": "qwen",
        "pi-eval": "pi",
        "antigravity": "agy",
        "cursor-cli": "cursor",
        "deepseek-dsh": "dsh",
        "tbs-evidence": "claude",
    }.get(h, h)


def family(k):
    k = k.lower().split("/")[-1]
    for prefix in (
        "gpt",
        "deepseek",
        "qwen",
        "glm",
        "gemini",
        "minimax",
        "kimi",
        "claude",
        "opus",
        "sonnet",
        "haiku",
        "grok",
        "mistral",
    ):
        if k.startswith(prefix):
            return "claude" if prefix in {"opus", "sonnet", "haiku"} else prefix
    return "unknown"
