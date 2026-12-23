export const LIVE_W203_POSITIVE_PAIRS: readonly {
  readonly cmd: string;
  readonly expected: string;
}[] = [
  {
    cmd: 'sed -i "s/foo/it\'s/g" notes.txt # KEEP-THIS-COMMENT',
    expected: "sd -F -- foo 'it'\\''s' notes.txt # KEEP-THIS-COMMENT",
  },
  { cmd: "sed -i s/foo/bar/g notes.txt", expected: "sd -F -- foo bar notes.txt" },
  { cmd: "sed --in-place 's|foo|baz|g' notes.txt", expected: "sd -F -- foo baz notes.txt" },
  { cmd: "sed -i s:foo:qux:g a.txt", expected: "sd -F -- foo qux a.txt" },
  {
    cmd: "grep -F foo a.txt",
    expected: "rg --no-config --encoding=none --color=never --no-heading -N -I -F -- foo a.txt",
  },
  {
    cmd: "grep -F -n foo a.txt",
    expected: "rg --no-config --encoding=none --color=never --no-heading -n -I -F -- foo a.txt",
  },
  {
    cmd: "grep -F -H foo a.txt",
    expected: "rg --no-config --encoding=none --color=never --no-heading -N -H -F -- foo a.txt",
  },
  {
    cmd: "grep -F -i foo a.txt",
    expected: "rg --no-config --encoding=none --color=never --no-heading -N -I -F -i -- foo a.txt",
  },
  {
    cmd: "grep -F -v foo a.txt",
    expected: "rg --no-config --encoding=none --color=never --no-heading -N -I -F -v -- foo a.txt",
  },
  {
    cmd: "grep -F -x foo a.txt",
    expected: "rg --no-config --encoding=none --color=never --no-heading -N -I -F -x -- foo a.txt",
  },
  {
    cmd: "grep -F -q foo a.txt",
    expected: "rg --no-config --encoding=none --color=never --no-heading -F -q -- foo a.txt",
  },
  {
    cmd: "grep -F -l foo a.txt b.txt",
    expected:
      "rg --no-config --encoding=none --color=never --no-heading -j1 -F -l -- foo a.txt b.txt",
  },
];

export const GREP_COMBO_FLAGS: readonly string[] = [
  "-F",
  "-F -n",
  "-F -H",
  "-F -h",
  "-F -i",
  "-F -v",
  "-F -x",
  "-F -q",
  "-F -l",
  "-F -o",
  "-F -n -H",
  "-F -n -h",
];

export const LIVE_E106_CASES: readonly { readonly cmd: string; readonly wantExit: number }[] = [
  { cmd: "node -e 'process.exit(7)' | tail -1", wantExit: 7 },
  { cmd: "node -e 'process.exit(3)' | node -e 'process.exit(7)' | tail -1", wantExit: 7 },
  { cmd: "node -e 'process.exit(0)' | node -e 'process.exit(0)' | tail -1", wantExit: 0 },
  { cmd: "node missing.js --help | tail -1", wantExit: 1 },
];

export const LIVE_NEGATIVE_FIXTURES: readonly {
  readonly cmd: string;
  readonly env?: Record<string, string>;
}[] = [
  { cmd: "sed -i s/foo/bar/g no\\\ntes.txt # KEEP-THIS-COMMENT" },
  { cmd: "sed -i s/foo/bar/g $'\\x61.txt'" },
  { cmd: "sed -i s/foo/bar/g ?.txt" },
  { cmd: "sed -i s/foo/bar/g {a,b}.txt" },
  { cmd: "sed -i s/foo/bar/g ~/notes.txt" },
  { cmd: "sed -i s/foo/bar/g link.txt" },
  { cmd: "sed -i s/foo/bar/g ro/secret.txt" },
  { cmd: "sd -F -- foo bar ro/secret.txt" },
  { cmd: "sd -F -- foo bar notes.txt ro/secret.txt" },
  { cmd: "sed -i s/foo/bar/g notes.txt ro/secret.txt" },
  { cmd: "sed -n -i s/foo/bar/g notes.txt" },
  { cmd: "sed -i.bak s/foo/bar/g notes.txt" },
  { cmd: "sed -i s/f.o/bar/g notes.txt" },
  { cmd: "sed -i 's/foo/bar/' notes.txt" },
  { cmd: "grep -F foo bin.txt" },
  { cmd: "grep -F foo" },
  { cmd: "grep -w foo a.txt" },
  { cmd: "grep -c foo a.txt" },
  { cmd: "grep -r foo ." },
  { cmd: "grep -A 1 foo a.txt" },
  { cmd: "grep -F -o -v foo a.txt" },
  { cmd: "grep -F -i foo a.txt", env: { LC_ALL: "tr_TR.UTF-8" } },
  { cmd: "grep -F -i foo a.txt", env: { LC_ALL: "az_AZ.UTF-8" } },
  { cmd: "grep -F -i foo a.txt", env: { LC_ALL: "tr-TR.utf8@euro" } },
  { cmd: "grep -F -i foo a.txt", env: { LC_ALL: "", LC_CTYPE: "tr_TR.UTF-8" } },
  { cmd: "grep -F -i foo a.txt", env: { LANG: "en_US.ISO-8859-9" } },
  { cmd: "sleep 1 | head -1" },
  { cmd: "rm -rf / | head -1" },
  { cmd: "tddmathcheck approve | tail -1" },
  { cmd: "# cm-next\ng++ a.cpp | head" },
  { cmd: "g++ a.cpp | head", env: { SHELLOPTS: "pipefail" } },
  { cmd: "rg foo a.ts" },
];
