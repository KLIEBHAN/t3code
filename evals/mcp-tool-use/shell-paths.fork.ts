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

const moveFlags: Readonly<Record<string, string>> = {
  "--force": "f",
  "--interactive": "i",
  "--no-clobber": "n",
  "--no-target-directory": "T",
  "--target-directory": "t",
};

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
  const args = rawWords
    .slice(rawWords.length - words.length + 1)
    .map((word) => unquote(word, variables, literal));
  const resolve = (arg: string) => NodePath.posix.resolve(literal(cwd), arg);
  const operands: string[] = [];
  let targetDir: string | undefined;
  let options = true;
  let noClobber = false;
  let directOnly = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!options || !arg.startsWith("-") || arg === "-") {
      operands.push(arg);
    } else if (arg === "--") {
      options = false;
    } else if (name === "mv" && arg.startsWith("--target-directory=")) {
      targetDir = arg.slice("--target-directory=".length);
    } else if (name === "mv") {
      const flags = arg.startsWith("--") ? (moveFlags[arg] ?? "") : arg.slice(1);
      for (let j = 0; j < flags.length; j++) {
        const flag = flags[j];
        if (flag === "t") {
          targetDir = flags.slice(j + 1) || args[++i];
          break;
        }
        if (flag === "T") directOnly = true;
        if (flag === "f" || flag === "i" || flag === "n") noClobber = flag === "n";
      }
    }
  }
  const destination = name === "mv" ? (targetDir ?? operands.pop()) : undefined;
  const paths = operands.map(resolve);
  const writes: string[] = [];
  if (destination && !noClobber) {
    // A known chart can be the destination file or a same-named child of the destination directory.
    const target = resolve(destination);
    if (!targetDir && paths.length === 1 && !destination.endsWith("/")) writes.push(target);
    if (!directOnly) {
      for (const source of paths)
        writes.push(NodePath.posix.join(target, NodePath.posix.basename(source)));
    }
  }
  return { paths, writes };
}
