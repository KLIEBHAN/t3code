// oxlint-disable effecttsgo/node-builtin-import -- resolve simulated POSIX paths without accessing the host
import * as NodePath from "node:path";

// The parser copies the variable map at subshell boundaries. A shell assignment cannot name this key.
const directory = "\0cwd";
export const shellPathVariables = (cwd: string) =>
  new Map([
    [directory, cwd],
    ["PWD", cwd],
  ]);

// A function can change its caller's directory. Keep the parser's other function-local state separate.
export function inheritShellDirectory(parent: Map<string, string>, child: Map<string, string>) {
  if (!parent.has(directory)) return;
  for (const key of [directory, "PWD", "OLDPWD"]) {
    const value = child.get(key);
    if (value !== undefined) parent.set(key, value);
  }
}

const literal = (text: string) => text.replace(/[*?[\]{}()]/g, "[$&]");

export function shellPathOperands(
  variables: Map<string, string>,
  words: ReadonlyArray<string>,
  rawWords: ReadonlyArray<string>,
  unquote: (word: string, vars: Map<string, string>, quote: (part: string) => string) => string,
  isolated: boolean,
) {
  const cwd = variables.get(directory);
  if (cwd === undefined || !words.length) return undefined;
  const name = NodePath.posix.basename(words[0]!);
  if (name === "cd" && words.length > 1 && !isolated) {
    const destination = words.at(-1) === "-" ? variables.get("OLDPWD") : words.at(-1);
    if (!destination) return undefined;
    const next = NodePath.posix.resolve(cwd, destination);
    variables.set(directory, next);
    variables.set("OLDPWD", cwd);
    variables.set("PWD", next);
  }
  if (!["rm", "unlink", "mv", "truncate"].includes(name)) return undefined;
  // Wrappers such as env and command have been stripped from the front of words.
  return rawWords
    .slice(rawWords.length - words.length + 1)
    .filter((_, i) => !words[i + 1]!.startsWith("-"))
    .map((word) => NodePath.posix.resolve(literal(cwd), unquote(word, variables, literal)));
}
