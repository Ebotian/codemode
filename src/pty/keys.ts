const NAMED_KEYS: Readonly<Record<string, string>> = {
  enter: "\r",
  cr: "\r",
  return: "\r",
  tab: "\t",
  btab: "\x1b[Z",
  "s-tab": "\x1b[Z",
  esc: "\x1b",
  escape: "\x1b",
  space: " ",
  bs: "\x7f",
  backspace: "\x7f",
  home: "\x1b[H",
  end: "\x1b[F",
  pgup: "\x1b[5~",
  pageup: "\x1b[5~",
  pgdn: "\x1b[6~",
  pagedown: "\x1b[6~",
  ins: "\x1b[2~",
  insert: "\x1b[2~",
  del: "\x1b[3~",
  delete: "\x1b[3~",
  f1: "\x1bOP",
  f2: "\x1bOQ",
  f3: "\x1bOR",
  f4: "\x1bOS",
  f5: "\x1b[15~",
  f6: "\x1b[17~",
  f7: "\x1b[18~",
  f8: "\x1b[19~",
  f9: "\x1b[20~",
  f10: "\x1b[21~",
  f11: "\x1b[23~",
  f12: "\x1b[24~",
};

const ARROW_SUFFIX: Readonly<Record<string, string>> = {
  up: "A",
  down: "B",
  right: "C",
  left: "D",
};

export function encodeKeyToken(token: string, appCursorKeys: boolean): string {
  if (token.startsWith("text:")) {
    return token.slice(5);
  }
  const lower = token.toLowerCase();
  const arrow = ARROW_SUFFIX[lower];
  if (arrow !== undefined) {
    return appCursorKeys ? `\x1bO${arrow}` : `\x1b[${arrow}`;
  }
  const named = NAMED_KEYS[lower];
  if (named !== undefined) {
    return named;
  }
  if (/^c-[a-z]$/i.test(token)) {
    const code = token.toLowerCase().charCodeAt(2) - 96;
    return String.fromCharCode(code);
  }
  if (token === "C-[") return "\x1b";
  if (token === "C-]") return "\x1d";
  if (/^m-.$/i.test(token)) {
    return `\x1b${token.slice(2)}`;
  }
  return token;
}

export function encodeKeySequence(tokens: readonly string[], appCursorKeys: boolean): string {
  return tokens.map((tok) => encodeKeyToken(tok, appCursorKeys)).join("");
}
