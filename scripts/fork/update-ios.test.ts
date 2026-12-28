// oxlint-disable effecttsgo/node-builtin-import -- Synchronous shell fixtures use execFileSync and inspect the resulting files before teardown.
// Fork: behavioral tests for iOS update scheduling, renewal, branch guards, locking, and warnings.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

const REPO_ROOT = NodePath.resolve(import.meta.dirname, "../..");
const CONFIG_SH = NodePath.join(REPO_ROOT, "scripts/fork/config.sh");
const BUILD_APP_SH = NodePath.join(REPO_ROOT, "scripts/fork/build-app.sh");
const BUILD_IOS_SH = NodePath.join(REPO_ROOT, "scripts/fork/build-ios.sh");
const UPDATE_IOS_SH = NodePath.join(REPO_ROOT, "scripts/fork/update-ios.sh");
const UPDATE_SH = NodePath.join(REPO_ROOT, "scripts/fork/update.sh");
const MANUAL_UPDATE_SH = NodePath.join(REPO_ROOT, "scripts/fork/manual-update.sh");
const FETCH_APP_SH = NodePath.join(REPO_ROOT, "scripts/fork/fetch-app.sh");
const SYNC_UPSTREAM_SH = NodePath.join(REPO_ROOT, "scripts/fork/sync-upstream.sh");
const FIXED_NOW = 1_800_000_000;

interface Fixture {
  readonly root: string;
  readonly repo: string;
  readonly stateDir: string;
  readonly binDir: string;
  readonly buildLog: string;
  readonly installLog: string;
  readonly pushLog: string;
  readonly iosUpdateLog: string;
}

const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function writeFakeMacAppBundle(bundlePath: string, commit: string, version: string) {
  NodeFS.mkdirSync(NodePath.join(bundlePath, "Contents"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(bundlePath, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
  <key>T3ForkCommit</key>
  <string>${commit}</string>
</dict>
</plist>
`,
  );
}

function writeExecutable(path: string, content: string) {
  NodeFS.writeFileSync(path, content, "utf8");
  NodeFS.chmodSync(path, 0o755);
}

function createFixture(
  options: {
    readonly buildExitCode?: number;
    readonly installShouldFail?: boolean;
    readonly renewedExpires?: number;
    readonly devicesJson?: string;
    readonly realBuildScript?: boolean;
    readonly realUpdateScript?: boolean;
  } = {},
): Fixture {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-update-ios-test-"));
  tempRoots.push(root);
  const repo = NodePath.join(root, "repo");
  const stateDir = NodePath.join(root, "state");
  const binDir = NodePath.join(root, "bin");
  const buildLog = NodePath.join(root, "build.log");
  const installLog = NodePath.join(root, "install.log");
  const pushLog = NodePath.join(root, "push.log");
  const iosUpdateLog = NodePath.join(root, "ios-update.log");

  NodeFS.mkdirSync(NodePath.join(repo, "scripts/fork"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(repo, "apps/mobile"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(repo, "apps/web"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(stateDir, "push/bark/scripts"), { recursive: true });
  NodeFS.mkdirSync(binDir, { recursive: true });

  // Copy the real config.sh and selected fork scripts under test into the scratch git repo.
  NodeFS.writeFileSync(
    NodePath.join(repo, "scripts/fork/config.sh"),
    NodeFS.readFileSync(CONFIG_SH, "utf8"),
  );
  NodeFS.copyFileSync(
    NodePath.join(REPO_ROOT, "scripts/fork/device-updates.py"),
    NodePath.join(repo, "scripts/fork/device-updates.py"),
  );
  if (options.realUpdateScript) {
    writeExecutable(
      NodePath.join(repo, "scripts/fork/update.sh"),
      NodeFS.readFileSync(UPDATE_SH, "utf8"),
    );
    writeExecutable(
      NodePath.join(repo, "scripts/fork/update-ios.sh"),
      `#!/usr/bin/env bash
set -euo pipefail
if lockf -s -k -t 0 "$FORK_STATE_DIR/update.lock" true 2>/dev/null; then
  lock_state="unlocked"
else
  lock_state="locked"
fi
echo "\${lock_state}:$*" >> "${iosUpdateLog}"
`,
    );
    writeExecutable(
      NodePath.join(repo, "scripts/fork/sync-upstream.sh"),
      "#!/usr/bin/env bash\nexit 0\n",
    );
    writeExecutable(
      NodePath.join(repo, "scripts/fork/build-app.sh"),
      `#!/usr/bin/env bash
echo "build-app" >> "${buildLog}"
exit 0
`,
    );
    writeExecutable(
      NodePath.join(repo, "scripts/fork/install-applet.sh"),
      "#!/usr/bin/env bash\nexit 0\n",
    );
  } else {
    writeExecutable(
      NodePath.join(repo, "scripts/fork/update-ios.sh"),
      NodeFS.readFileSync(UPDATE_IOS_SH, "utf8"),
    );
  }

  // Copy the real build-ios.sh when testing its lockf wrapper; otherwise stub staging.
  const renewedExpires = options.renewedExpires ?? FIXED_NOW + 7 * 86_400;
  const buildExitCode = options.buildExitCode ?? 0;
  if (options.realBuildScript) {
    writeExecutable(
      NodePath.join(repo, "scripts/fork/build-ios.sh"),
      NodeFS.readFileSync(BUILD_IOS_SH, "utf8"),
    );
  } else {
    writeExecutable(
      NodePath.join(repo, "scripts/fork/build-ios.sh"),
      `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "${buildLog}"
${buildExitCode !== 0 ? `exit ${buildExitCode}` : ""}
commit="$(git rev-parse HEAD)"
mkdir -p "$FORK_STATE_DIR/staged-ios/T3CodeFork.app"
cat >"$FORK_STATE_DIR/staged-ios/meta.env" <<EOF
commit=$commit
version=2.3.0
built_at=${FIXED_NOW}
profile_expires=${renewedExpires}
team_id=TEAMTEST01
bundle_id=com.kliebhan.t3code-fork
EOF
`,
    );
  }

  // Stub deterministic date, pod, osascript, and xcrun (devicectl list/install) on PATH.
  writeExecutable(
    NodePath.join(binDir, "date"),
    `#!/usr/bin/env bash
case "\${1:-}" in
  +%s) echo "\${TEST_NOW_EPOCH:-${FIXED_NOW}}" ;;
  +%H) echo "\${TEST_NOW_HOUR:-12}" ;;
  +%Y-%m-%d) echo "\${TEST_NOW_DAY:-2027-01-15}" ;;
  *) /bin/date "$@" ;;
esac
`,
  );
  writeExecutable(NodePath.join(binDir, "pod"), "#!/usr/bin/env bash\nexit 0\n");
  writeExecutable(NodePath.join(binDir, "osascript"), "#!/usr/bin/env bash\nexit 0\n");
  const defaultDevicesJson = JSON.stringify({
    result: {
      devices: [
        {
          properties: {
            hardware: { reality: "physical", platform: "watchOS", udid: "UDID-WATCH-1" },
            connection: { pairingState: "paired", transportType: "localNetwork" },
            state: { name: "Test Watch" },
          },
        },
        {
          properties: {
            hardware: { reality: "physical", platform: "iOS", udid: "UDID-TEST-1" },
            connection: { pairingState: "paired", transportType: "localNetwork" },
            state: { name: "Test iPhone" },
          },
        },
      ],
    },
  });
  const devicesJson = options.devicesJson ?? defaultDevicesJson;
  writeExecutable(
    NodePath.join(binDir, "xcrun"),
    `#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = "devicectl" ] && [ "$2" = "list" ]; then
  cat <<'JSON'
${devicesJson}
JSON
  exit 0
fi
if [ "$1" = "devicectl" ] && [ "$2" = "device" ] && [ "$3" = "install" ]; then
  echo "$*" >> "${installLog}"
  ${options.installShouldFail ? "exit 1" : "exit 0"}
fi
exit 1
`,
  );

  // Stub vp env hook: prepends stub binDir after config.sh resets PATH.
  NodeFS.writeFileSync(NodePath.join(root, "vp-env.sh"), `PATH="${binDir}:$PATH"\n`, "utf8");

  // Stub Bark sender so we can verify phone notifications and deduplication.
  writeExecutable(
    NodePath.join(stateDir, "push/python3"),
    `#!/usr/bin/env bash
echo "$*" >> "${pushLog}"
`,
  );
  NodeFS.writeFileSync(NodePath.join(stateDir, "push/bark/scripts/send.py"), "# stub\n");

  const git = (args: string[]) =>
    NodeChildProcess.execFileSync("git", args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
      stdio: "pipe",
    })
      .toString()
      .trim();

  git(["init", "-b", "pi-prompt-suggestions"]);
  NodeFS.writeFileSync(NodePath.join(repo, "apps/mobile/index.ts"), "export const v = 1;\n");
  NodeFS.writeFileSync(NodePath.join(repo, "apps/web/index.ts"), "export const w = 1;\n");
  git(["add", "."]);
  git(["commit", "-m", "initial"]);

  return { root, repo, stateDir, binDir, buildLog, installLog, pushLog, iosUpdateLog };
}

function runForkScript(
  fixture: Fixture,
  scriptPath: string,
  args: string[],
  extraEnv: Record<string, string> = {},
  timeoutMs?: number,
): { readonly exitCode: number; readonly output: string } {
  try {
    const output = NodeChildProcess.execFileSync("bash", [scriptPath, ...args], {
      cwd: fixture.repo,
      env: {
        ...process.env,
        // A test run inside a scheduled update.sh or iOS script inherits its lock markers; each fixture takes its own lock.
        FORK_UPDATE_LOCKED: "",
        FORK_IOS_UPDATE_LOCKED: "",
        FORK_IOS_BUILD_LOCKED: "",
        FORK_SYNC_LOCKED: "",
        PATH: `${fixture.binDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
        VP_ENV: NodePath.join(fixture.root, "vp-env.sh"),
        FORK_STATE_DIR: fixture.stateDir,
        FORK_APP_PATH: NodePath.join(fixture.root, "installed/T3 Code (Fork).app"),
        FORK_BUILD_HOST: "",
        FORK_IOS_DEVICE: "",
        FORK_IOS_AUTO_UPDATE: "1",
        FORK_PI_NPM_DIR: NodePath.join(fixture.root, "pi-npm"),
        FORK_PROFILE_AGENTS_DIR: NodePath.join(fixture.root, "launch-agents"),
        ...extraEnv,
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      ...(timeoutMs !== undefined ? { timeout: timeoutMs } : {}),
    });
    return { exitCode: 0, output };
  } catch (error) {
    const failed = error as { status?: number; stdout?: string; stderr?: string };
    return {
      exitCode: failed.status ?? 1,
      output: `${failed.stdout ?? ""}${failed.stderr ?? ""}`,
    };
  }
}

function runUpdateIos(
  fixture: Fixture,
  args: string[],
  extraEnv: Record<string, string> = {},
): { readonly exitCode: number; readonly output: string } {
  return runForkScript(fixture, "scripts/fork/update-ios.sh", args, extraEnv);
}

// Holds a real macOS lockf lock until fn finishes, using stdout readiness instead of polling.
async function withFileLock<T>(lockPath: string, fn: () => T | Promise<T>): Promise<T> {
  NodeFS.mkdirSync(NodePath.dirname(lockPath), { recursive: true });
  const holder = NodeChildProcess.spawn(
    "lockf",
    ["-s", "-k", "-t", "0", lockPath, "sh", "-c", "printf locked; exec cat"],
    { stdio: ["pipe", "pipe", "pipe"] },
  );

  await new Promise<void>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    holder.stdout.setEncoding("utf8");
    holder.stderr.setEncoding("utf8");
    holder.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.includes("locked")) {
        resolve();
      }
    });
    holder.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    holder.once("error", reject);
    holder.once("exit", (code) => {
      if (!stdout.includes("locked")) {
        reject(new Error(`lockf holder exited early (code ${String(code)}): ${stderr}`));
      }
    });
  });

  try {
    return await fn();
  } finally {
    const exited = new Promise<void>((resolve) => {
      if (holder.exitCode !== null || holder.signalCode !== null) {
        resolve();
        return;
      }
      holder.once("close", () => resolve());
    });
    holder.stdin.end();
    await exited;
  }
}

function readLines(path: string): string[] {
  try {
    return NodeFS.readFileSync(path, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function gitHead(repo: string): string {
  return NodeChildProcess.execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repo,
    encoding: "utf8",
  }).trim();
}

function commitChange(repo: string, relPath: string, content: string): string {
  const fullPath = NodePath.join(repo, relPath);
  NodeFS.mkdirSync(NodePath.dirname(fullPath), { recursive: true });
  NodeFS.writeFileSync(fullPath, content, "utf8");
  NodeChildProcess.execFileSync("git", ["add", relPath], { cwd: repo });
  NodeChildProcess.execFileSync("git", ["commit", "-m", `update ${relPath}`], {
    cwd: repo,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    stdio: "pipe",
  });
  return gitHead(repo);
}

// oxlint-disable-next-line t3code/no-global-process-runtime -- Shell harness executes macOS lockf; skip on non-macOS hosts.
describe.skipIf(NodeOS.platform() !== "darwin")("scripts/fork/update-ios.sh", () => {
  it("skips rebuilds for non-iOS changes and stages + installs mobile changes immediately", () => {
    const fixture = createFixture({ renewedExpires: FIXED_NOW + 7 * 86_400 });
    const initialHead = gitHead(fixture.repo);

    // Seed an already-installed build with 5 days left (no renewal needed).
    NodeFS.writeFileSync(
      NodePath.join(fixture.stateDir, "ios-installed.env"),
      `device=UDID-TEST-1\ncommit=${initialHead}\nprofile_expires=${FIXED_NOW + 5 * 86_400}\n`,
    );

    // A web-only commit must not trigger an iOS build or install.
    commitChange(fixture.repo, "apps/web/index.ts", "export const w = 2;\n");
    const webResult = runUpdateIos(fixture, ["--scheduled"], { TEST_NOW_HOUR: "14" });
    expect(webResult.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toEqual([]);
    expect(readLines(fixture.installLog)).toEqual([]);

    // --build-only stages a mobile commit without installing wirelessly.
    const stagedOnlyHead = commitChange(
      fixture.repo,
      "apps/mobile/index.ts",
      "export const v = 2;\n",
    );
    const buildOnlyResult = runUpdateIos(fixture, ["--scheduled", "--build-only"], {
      TEST_NOW_HOUR: "14",
    });
    expect(buildOnlyResult.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toEqual(["--stage"]);
    expect(readLines(fixture.installLog)).toEqual([]);
    const report = NodePath.join(fixture.stateDir, "device-updates.json");
    const readReport = () => NodeFS.readFileSync(report, "utf8");
    expect(NodeFS.statSync(report).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readReport())).toEqual({
      reportedAt: expect.any(String),
      mac: { installed: null, staged: null },
      iphone: {
        installed: {
          commit: initialHead,
          version: "",
          pullRequests: [],
          profileExpiresAt: "2027-01-20T08:00:00+00:00",
        },
        staged: {
          commit: stagedOnlyHead,
          version: "2.3.0",
          pullRequests: [],
          profileExpiresAt: "2027-01-22T08:00:00+00:00",
        },
      },
    });

    // A regular scheduled daytime run installs the staged bundle wirelessly immediately and notifies once.
    const daytimeResult = runUpdateIos(fixture, ["--scheduled"], { TEST_NOW_HOUR: "14" });
    expect(daytimeResult.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toEqual(["--stage"]);
    expect(readLines(fixture.installLog)).toHaveLength(1);
    expect(JSON.parse(readReport())).toMatchObject({
      iphone: {
        installed: { commit: stagedOnlyHead, version: "2.3.0", pullRequests: [] },
        staged: null,
      },
    });
    expect(readReport()).not.toContain("UDID-TEST-1");
    expect(
      NodeFS.readFileSync(NodePath.join(fixture.stateDir, "ios-installed.env"), "utf8"),
    ).toContain(`commit=${stagedOnlyHead}`);
    expect(readLines(fixture.pushLog).filter((line) => line.includes("--event info"))).toHaveLength(
      1,
    );

    // A second scheduled run without new changes neither rebuilds nor reinstalls.
    const idleResult = runUpdateIos(fixture, ["--scheduled"], { TEST_NOW_HOUR: "15" });
    expect(idleResult.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toEqual(["--stage"]);
    expect(readLines(fixture.installLog)).toHaveLength(1);
  });

  it("renews expiring profiles with --renew-profile and warns once when unreachable", () => {
    const fixture = createFixture({
      installShouldFail: true,
      renewedExpires: FIXED_NOW + 7 * 86_400,
    });
    const head = gitHead(fixture.repo);

    // 20 hours left: triggers renewal (<= 48h) and warning (<= 36h); unreachable device does not fail run.
    NodeFS.writeFileSync(
      NodePath.join(fixture.stateDir, "ios-installed.env"),
      `device=UDID-TEST-1\ncommit=${head}\nprofile_expires=${FIXED_NOW + 20 * 3600}\n`,
    );

    const outcomeFile = NodePath.join(fixture.stateDir, "ui-ios-outcome.txt");
    const first = runUpdateIos(fixture, ["--scheduled"], {
      TEST_NOW_HOUR: "14",
      FORK_IOS_RESULT_FILE: outcomeFile,
    });
    expect(first.exitCode).toBe(0);
    expect(NodeFS.readFileSync(outcomeFile, "utf8").trim()).toBe("status=waiting");
    expect(readLines(fixture.buildLog)).toEqual(["--stage --renew-profile"]);
    // Install attempted immediately; unreachable device leaves staged build waiting without failing run.
    expect(readLines(fixture.installLog)).toHaveLength(1);
    const warningsAfterFirst = readLines(fixture.pushLog).filter((line) =>
      line.includes("--event rueckfrage"),
    );
    expect(warningsAfterFirst).toHaveLength(1);

    // Second scheduled run does not rebuild (staged profile is already fresh) and does not re-warn.
    const second = runUpdateIos(fixture, ["--scheduled"], { TEST_NOW_HOUR: "15" });
    expect(second.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toEqual(["--stage --renew-profile"]);
    const warningsAfterSecond = readLines(fixture.pushLog).filter((line) =>
      line.includes("--event rueckfrage"),
    );
    expect(warningsAfterSecond).toHaveLength(1);
  });

  it("alerts once on build failure and skips retrying the same commit that day", () => {
    const fixture = createFixture({ buildExitCode: 1 });

    const first = runUpdateIos(fixture, ["--scheduled"], { TEST_NOW_HOUR: "14" });
    expect(first.exitCode).toBe(1);
    expect(readLines(fixture.buildLog)).toHaveLength(1);
    expect(
      readLines(fixture.pushLog).filter((line) => line.includes("--event fehler")),
    ).toHaveLength(1);

    const second = runUpdateIos(fixture, ["--scheduled"], { TEST_NOW_HOUR: "15" });
    expect(second.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toHaveLength(1);
    expect(
      readLines(fixture.pushLog).filter((line) => line.includes("--event fehler")),
    ).toHaveLength(1);
  });

  it("handles build lock contention, stalled renewal backoff, and expiry warnings without a resolved device", () => {
    // Exit 75 from build-ios.sh (concurrent build lock) is non-fatal and must not alert or mark failed.
    const lockedFixture = createFixture({ buildExitCode: 75 });
    const lockedRun = runUpdateIos(lockedFixture, ["--scheduled"], { TEST_NOW_HOUR: "14" });
    expect(lockedRun.exitCode).toBe(0);
    expect(readLines(lockedFixture.buildLog)).toHaveLength(1);
    expect(readLines(lockedFixture.pushLog)).toEqual([]);
    expect(NodeFS.existsSync(NodePath.join(lockedFixture.stateDir, "ios-build-failed"))).toBe(
      false,
    );

    // If --renew-profile returns an unchanged expiry, scheduled runs back off for the rest of the day.
    const stalledExpiry = FIXED_NOW + 30 * 3600;
    const stalledFixture = createFixture({
      renewedExpires: stalledExpiry,
      installShouldFail: true,
    });
    const stalledHead = gitHead(stalledFixture.repo);
    NodeFS.writeFileSync(
      NodePath.join(stalledFixture.stateDir, "ios-installed.env"),
      `device=UDID-TEST-1\ncommit=${stalledHead}\nprofile_expires=${stalledExpiry}\n`,
    );
    expect(runUpdateIos(stalledFixture, ["--scheduled"], { TEST_NOW_HOUR: "14" }).exitCode).toBe(0);
    expect(readLines(stalledFixture.buildLog)).toEqual(["--stage --renew-profile"]);
    expect(runUpdateIos(stalledFixture, ["--scheduled"], { TEST_NOW_HOUR: "15" }).exitCode).toBe(0);
    expect(readLines(stalledFixture.buildLog)).toEqual(["--stage --renew-profile"]);

    // Even when no paired iOS device resolves, Step 3 still sends the Day-6 expiry warning once.
    const noDeviceFixture = createFixture({
      devicesJson: JSON.stringify({ result: { devices: [] } }),
    });
    const noDeviceHead = gitHead(noDeviceFixture.repo);
    NodeFS.writeFileSync(
      NodePath.join(noDeviceFixture.stateDir, "ios-installed.env"),
      `device=UDID-TEST-1\ncommit=${noDeviceHead}\nprofile_expires=${FIXED_NOW + 20 * 3600}\n`,
    );
    const noDeviceRun = runUpdateIos(noDeviceFixture, ["--scheduled"], { TEST_NOW_HOUR: "14" });
    expect(noDeviceRun.exitCode).toBe(0);
    expect(readLines(noDeviceFixture.buildLog)).toEqual([]);
    expect(readLines(noDeviceFixture.installLog)).toEqual([]);
    expect(
      readLines(noDeviceFixture.pushLog).filter((line) => line.includes("--event rueckfrage")),
    ).toHaveLength(1);
  });

  it("enforces branch guards for scheduled runs while allowing manual --now builds", () => {
    // update-ios.sh refuses --scheduled (alone or with --now) on a non-fork branch,
    // while allowing manual --now builds so feature branches can still be tested on device.
    const iosFixture = createFixture();
    NodeChildProcess.execFileSync("git", ["checkout", "-b", "some-feature-branch"], {
      cwd: iosFixture.repo,
      stdio: "pipe",
    });
    const featureHead = commitChange(
      iosFixture.repo,
      "apps/mobile/index.ts",
      "export const v = 3;\n",
    );

    const scheduledRun = runUpdateIos(iosFixture, ["--scheduled"], { TEST_NOW_HOUR: "03" });
    expect(scheduledRun.exitCode).toBe(2);
    expect(scheduledRun.output).toContain("check out pi-prompt-suggestions first");
    expect(readLines(iosFixture.buildLog)).toEqual([]);
    expect(readLines(iosFixture.installLog)).toEqual([]);

    const scheduledNowRun = runUpdateIos(iosFixture, ["--scheduled", "--now"], {
      TEST_NOW_HOUR: "03",
    });
    expect(scheduledNowRun.exitCode).toBe(2);
    expect(readLines(iosFixture.buildLog)).toEqual([]);
    expect(readLines(iosFixture.installLog)).toEqual([]);

    const manualNowRun = runUpdateIos(iosFixture, ["--now"], { TEST_NOW_HOUR: "14" });
    expect(manualNowRun.exitCode).toBe(0);
    expect(readLines(iosFixture.buildLog)).toEqual(["--stage"]);
    expect(readLines(iosFixture.installLog)).toHaveLength(1);
    expect(
      NodeFS.readFileSync(NodePath.join(iosFixture.stateDir, "ios-installed.env"), "utf8"),
    ).toContain(`commit=${featureHead}`);

    // update.sh --scheduled must not invoke update-ios.sh when its own branch guard exits 2.
    const updateFixture = createFixture({ realUpdateScript: true });
    NodeChildProcess.execFileSync("git", ["checkout", "-b", "some-feature-branch"], {
      cwd: updateFixture.repo,
      stdio: "pipe",
    });
    const updateWrongBranch = runForkScript(
      updateFixture,
      "scripts/fork/update.sh",
      ["--scheduled"],
      { TEST_NOW_HOUR: "14" },
    );
    expect(updateWrongBranch.exitCode).toBe(2);
    expect(updateWrongBranch.output).toContain("check out pi-prompt-suggestions first");
    expect(readLines(updateFixture.iosUpdateLog)).toEqual([]);
  });

  it("serializes update-ios.sh, build-ios.sh, and update.sh with lockf and runs iOS outside update.lock", async () => {
    // 1. Holding update-ios.lock causes update-ios.sh to exit 0 cleanly without building or pushing.
    const iosLockFixture = createFixture();
    await withFileLock(NodePath.join(iosLockFixture.stateDir, "update-ios.lock"), () => {
      const result = runUpdateIos(iosLockFixture, ["--scheduled"], { TEST_NOW_HOUR: "14" });
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("update-ios: another run is active");
      expect(readLines(iosLockFixture.buildLog)).toEqual([]);
      expect(readLines(iosLockFixture.installLog)).toEqual([]);
      expect(readLines(iosLockFixture.pushLog)).toEqual([]);
    });

    // 2. Holding build-ios.lock makes build-ios.sh exit 75, and update-ios.sh treats it as non-fatal.
    const buildLockFixture = createFixture({ realBuildScript: true });
    await withFileLock(NodePath.join(buildLockFixture.stateDir, "build-ios.lock"), () => {
      const directBuild = runForkScript(buildLockFixture, "scripts/fork/build-ios.sh", ["--stage"]);
      expect(directBuild.exitCode).toBe(75);
      expect(directBuild.output).toContain("build-ios: another iOS build is already running");

      const scheduledIos = runUpdateIos(buildLockFixture, ["--scheduled"], { TEST_NOW_HOUR: "14" });
      expect(scheduledIos.exitCode).toBe(0);
      expect(scheduledIos.output).toContain("another iOS build is already running; skipping");
      expect(readLines(buildLockFixture.pushLog)).toEqual([]);
      expect(NodeFS.existsSync(NodePath.join(buildLockFixture.stateDir, "ios-build-failed"))).toBe(
        false,
      );
    });

    // 3. Holding update.lock skips update-ios.sh; once free, scheduled update.sh runs iOS unlocked.
    const updateLockFixture = createFixture({ realUpdateScript: true });
    const head = gitHead(updateLockFixture.repo);
    NodeFS.writeFileSync(NodePath.join(updateLockFixture.stateDir, "last-sync"), `${FIXED_NOW}\n`);
    NodeFS.writeFileSync(NodePath.join(updateLockFixture.stateDir, "build-failed"), `${head}\n`);

    await withFileLock(NodePath.join(updateLockFixture.stateDir, "update.lock"), () => {
      const busyRun = runForkScript(updateLockFixture, "scripts/fork/update.sh", ["--scheduled"], {
        TEST_NOW_HOUR: "14",
      });
      expect(busyRun.exitCode).toBe(0);
      expect(busyRun.output).toContain("update: another run is active");
      expect(readLines(updateLockFixture.iosUpdateLog)).toEqual([]);
    });

    // Non-scheduled update.sh must not trigger the scheduled iOS step.
    const manualRun = runForkScript(updateLockFixture, "scripts/fork/update.sh", [], {
      TEST_NOW_HOUR: "14",
    });
    expect(manualRun.exitCode).toBe(0);
    expect(readLines(updateLockFixture.iosUpdateLog)).toEqual([]);

    // Scheduled update.sh on the fork branch runs update-ios.sh after releasing update.lock.
    const scheduledRun = runForkScript(
      updateLockFixture,
      "scripts/fork/update.sh",
      ["--scheduled"],
      { TEST_NOW_HOUR: "14" },
    );
    expect(scheduledRun.exitCode).toBe(0);
    expect(readLines(updateLockFixture.iosUpdateLog)).toEqual(["unlocked:--scheduled"]);
  });

  it("moves a fetching Mac's scripts only while no other update run holds update.lock", async () => {
    const fixture = createFixture({ realUpdateScript: true });
    // fetch-app.sh stub: offers the commit in $FORK_STATE_DIR/offered and fetches nothing.
    const fetchApp = NodePath.join(fixture.repo, "scripts/fork/fetch-app.sh");
    const fetchAppSource = `#!/usr/bin/env bash
if [ "\${1:-}" = "--commit" ]; then cat "$FORK_STATE_DIR/offered"; fi
exit 0
`;
    writeExecutable(fetchApp, fetchAppSource);
    const base = commitChange(fixture.repo, "scripts/fork/fetch-app.sh", fetchAppSource);

    // origin is one fork commit ahead, and the build host offers that commit's app.
    const origin = NodePath.join(fixture.root, "origin");
    NodeChildProcess.execFileSync("git", ["clone", "--quiet", fixture.repo, origin]);
    const offered = commitChange(origin, "apps/web/index.ts", "export const w = 2;\n");
    NodeChildProcess.execFileSync("git", ["remote", "add", "origin", `file://${origin}`], {
      cwd: fixture.repo,
    });
    NodeFS.writeFileSync(NodePath.join(fixture.stateDir, "offered"), `${offered}\n`);
    const env = { FORK_BUILD_HOST: "build-mac.test", TEST_NOW_HOUR: "14" };

    // A run that holds update.lock reads these scripts as it goes, so they stay put.
    await withFileLock(NodePath.join(fixture.stateDir, "update.lock"), () => {
      const busyRun = runForkScript(fixture, "scripts/fork/update.sh", [], env);
      expect(busyRun.exitCode).toBe(0);
      expect(busyRun.output).toContain("update: another run is active");
      expect(gitHead(fixture.repo)).toBe(base);
    });

    const freeRun = runForkScript(fixture, "scripts/fork/update.sh", [], env);
    expect(freeRun.exitCode).toBe(0);
    expect(gitHead(fixture.repo)).toBe(offered);
  });

  it("skips macOS desktop rebuilds on apps/mobile-only commits while still running update-ios.sh", () => {
    const fixture = createFixture({ realUpdateScript: true });
    const baseHead = gitHead(fixture.repo);
    NodeFS.writeFileSync(NodePath.join(fixture.stateDir, "last-sync"), `${FIXED_NOW}\n`);

    const installedPlistDir = NodePath.join(fixture.root, "installed/T3 Code (Fork).app/Contents");
    NodeFS.mkdirSync(installedPlistDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(installedPlistDir, "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>T3ForkCommit</key><string>${baseHead}</string></dict></plist>
`,
      "utf8",
    );

    // Mobile-only commit: macOS build is skipped, iOS scheduled update still runs.
    commitChange(fixture.repo, "apps/mobile/index.ts", "export const v = 2;\n");
    const mobileOnlyRun = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_HOUR: "14",
    });
    expect(mobileOnlyRun.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toEqual([]);
    expect(readLines(fixture.iosUpdateLog)).toEqual(["unlocked:--scheduled"]);

    // Moving a file out of apps/web into apps/mobile removes a desktop input and must trigger a macOS rebuild.
    NodeChildProcess.execFileSync("git", ["mv", "apps/web/index.ts", "apps/mobile/moved-web.ts"], {
      cwd: fixture.repo,
      stdio: "pipe",
    });
    NodeChildProcess.execFileSync("git", ["commit", "-m", "move web file to mobile"], {
      cwd: fixture.repo,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
      stdio: "pipe",
    });
    const renameOutOfWebRun = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_HOUR: "14",
    });
    expect(renameOutOfWebRun.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toEqual(["build-app"]);

    // Ordinary web/desktop edit also triggers a macOS rebuild as usual.
    commitChange(fixture.repo, "apps/web/other.ts", "export const w = 2;\n");
    const webChangeRun = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_HOUR: "14",
    });
    expect(webChangeRun.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toEqual(["build-app", "build-app"]);
  });

  it("triggers iOS builds on native/apple-speech, patches, and renames out of apps/mobile while skipping desktop-only native changes", () => {
    const fixture = createFixture();
    const initialHead = gitHead(fixture.repo);

    NodeFS.writeFileSync(
      NodePath.join(fixture.stateDir, "ios-installed.env"),
      [
        "device=UDID-TEST-1",
        `commit=${initialHead}`,
        "version=2.3.0",
        `built_at=${FIXED_NOW - 3600}`,
        `profile_expires=${FIXED_NOW + 6 * 86_400}`,
        `installed_at=${FIXED_NOW - 3600}`,
      ].join("\n") + "\n",
    );

    // Desktop-only native code must not trigger an iOS rebuild.
    commitChange(fixture.repo, "native/libghostty-vt/foo.c", "int x = 1;\n");
    const desktopNativeRun = runUpdateIos(fixture, ["--scheduled"], { TEST_NOW_HOUR: "14" });
    expect(desktopNativeRun.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toEqual([]);

    // Shared iOS Apple Speech Swift file must trigger an iOS rebuild.
    commitChange(
      fixture.repo,
      "native/apple-speech/AppleSpeechEngine.swift",
      "struct AppleSpeechEngine {}\n",
    );
    const appleSpeechRun = runUpdateIos(fixture, ["--scheduled"], { TEST_NOW_HOUR: "14" });
    expect(appleSpeechRun.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toEqual(["--stage"]);

    // Native module patch edits under patches/ must trigger an iOS rebuild.
    commitChange(fixture.repo, "patches/expo-audio@58.0.11.patch", "--- a/foo\n+++ b/foo\n");
    const patchRun = runUpdateIos(fixture, ["--scheduled"], { TEST_NOW_HOUR: "14" });
    expect(patchRun.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toEqual(["--stage", "--stage"]);

    // Moving a file out of apps/mobile into apps/web removes an iOS input and must trigger a rebuild.
    NodeChildProcess.execFileSync(
      "git",
      ["mv", "apps/mobile/index.ts", "apps/web/moved-from-mobile.ts"],
      {
        cwd: fixture.repo,
        stdio: "pipe",
      },
    );
    NodeChildProcess.execFileSync("git", ["commit", "-m", "move mobile file to web"], {
      cwd: fixture.repo,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
      stdio: "pipe",
    });
    const renameOutOfMobileRun = runUpdateIos(fixture, ["--scheduled"], { TEST_NOW_HOUR: "14" });
    expect(renameOutOfMobileRun.exitCode).toBe(0);
    expect(readLines(fixture.buildLog)).toEqual(["--stage", "--stage", "--stage"]);
  });

  it("reuses prebuild across incremental source, Android, and runtime-asset edits and uses --no-install for config-only updates", () => {
    const fixture = createFixture({ realBuildScript: true });
    const prebuildLog = NodePath.join(fixture.root, "prebuild.log");
    const mutatePodfileFlag = NodePath.join(fixture.root, "mutate-podfile");

    // Seed minimal repo files and the AppleSpeechEngine.swift symlink matching the real repo layout.
    NodeFS.writeFileSync(NodePath.join(fixture.repo, "apps/mobile/app.config.ts"), "export {};\n");
    NodeFS.writeFileSync(NodePath.join(fixture.repo, "apps/mobile/package.json"), "{}\n");
    NodeFS.writeFileSync(NodePath.join(fixture.repo, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
    NodeFS.mkdirSync(NodePath.join(fixture.repo, "node_modules"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(fixture.repo, "node_modules/.modules.yaml"), "ok: true\n");
    NodeFS.mkdirSync(NodePath.join(fixture.repo, "native/apple-speech"), { recursive: true });
    const speechTarget = NodePath.join(fixture.repo, "native/apple-speech/AppleSpeechEngine.swift");
    NodeFS.writeFileSync(speechTarget, "struct Engine { let v = 1 }\n");
    const moduleIosDir = NodePath.join(
      fixture.repo,
      "apps/mobile/modules/t3-voice-transcription/ios",
    );
    const moduleAndroidDir = NodePath.join(
      fixture.repo,
      "apps/mobile/modules/t3-voice-transcription/android/src",
    );
    NodeFS.mkdirSync(moduleIosDir, { recursive: true });
    NodeFS.mkdirSync(moduleAndroidDir, { recursive: true });
    NodeFS.symlinkSync(
      "../../../../../native/apple-speech/AppleSpeechEngine.swift",
      NodePath.join(moduleIosDir, "AppleSpeechEngine.swift"),
    );
    NodeFS.writeFileSync(
      NodePath.join(moduleIosDir, "T3VoiceTranscription.podspec"),
      "Pod::Spec.new {}\n",
    );
    NodeFS.mkdirSync(NodePath.join(fixture.repo, "apps/mobile/plugins"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(fixture.repo, "apps/mobile/assets/welcome-motion"), {
      recursive: true,
    });
    NodeFS.mkdirSync(NodePath.join(fixture.repo, "patches"), { recursive: true });
    const patchFile = NodePath.join(fixture.repo, "patches/expo-audio@58.0.11.patch");
    NodeFS.writeFileSync(patchFile, "--- a/a\n+++ b/a\n");

    writeExecutable(
      NodePath.join(fixture.binDir, "vp"),
      `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "${prebuildLog}"
mkdir -p ios/T3CodeFork.xcworkspace ios/Pods
touch ios/Pods/Manifest.lock
[ -f ios/Podfile ] || echo "pod 'Base'" > ios/Podfile
if [ -f "${mutatePodfileFlag}" ] && [[ "$*" == *"--no-install"* ]]; then
  echo "pod 'NewPlugin'" >> ios/Podfile
fi
`,
    );
    writeExecutable(
      NodePath.join(fixture.binDir, "xcodebuild"),
      `#!/usr/bin/env bash
set -euo pipefail
app_dir="$FORK_STATE_DIR/ios-derived-data/Build/Products/Release-iphoneos/T3CodeFork.app"
mkdir -p "$app_dir"
cat >"$app_dir/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>2.3.0</string></dict></plist>
PLIST
`,
    );
    writeExecutable(NodePath.join(fixture.binDir, "node"), "#!/usr/bin/env bash\nexit 0\n");

    const buildEnv = { FORK_IOS_TEAM_ID: "TEAMTEST01" };

    // 1. First build runs clean prebuild and records both fingerprints.
    const first = runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv);
    expect(first.exitCode).toBe(0);
    expect(readLines(prebuildLog)).toEqual(["exec expo prebuild --clean --platform ios"]);

    // 2. Existing Swift source edits, Android files/plugins, and runtime Metro assets reuse cached prebuild.
    NodeFS.writeFileSync(speechTarget, "struct Engine { let v = 2 }\n");
    NodeFS.writeFileSync(NodePath.join(moduleAndroidDir, "Recorder.kt"), "class Recorder\n");
    NodeFS.writeFileSync(
      NodePath.join(fixture.repo, "apps/mobile/plugins/withAndroidSample.cjs"),
      "module.exports = (c) => c;\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(fixture.repo, "apps/mobile/assets/welcome-motion/frame.png"),
      "png-bytes",
    );
    const cached = runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv);
    expect(cached.exitCode).toBe(0);
    expect(cached.output).toContain("reusing cached prebuild");
    expect(readLines(prebuildLog)).toHaveLength(1);

    // 3. Config-only app.config.ts edit runs --no-install without wiping Pods when Podfile stays unchanged.
    NodeFS.writeFileSync(
      NodePath.join(fixture.repo, "apps/mobile/app.config.ts"),
      "export const v = 2;\n",
    );
    const configOnly = runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv);
    expect(configOnly.exitCode).toBe(0);
    expect(configOnly.output).toContain("without reinstalling Pods");
    expect(readLines(prebuildLog).at(-1)).toBe("exec expo prebuild --no-install --platform ios");

    // 4. If a config-only prebuild mutates Podfile, build-ios.sh escalates to --clean.
    NodeFS.writeFileSync(mutatePodfileFlag, "1\n");
    NodeFS.writeFileSync(
      NodePath.join(fixture.repo, "apps/mobile/app.config.ts"),
      "export const v = 3;\n",
    );
    const escalated = runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv);
    expect(escalated.exitCode).toBe(0);
    expect(readLines(prebuildLog).slice(-2)).toEqual([
      "exec expo prebuild --no-install --platform ios",
      "exec expo prebuild --clean --platform ios",
    ]);
    NodeFS.rmSync(mutatePodfileFlag, { force: true });

    // 5. Adding a new Swift source file or editing a native patch invalidates the Pods tier (--clean).
    const beforeNewFile = readLines(prebuildLog).length;
    NodeFS.writeFileSync(NodePath.join(moduleIosDir, "ExtraHelper.swift"), "struct Extra {}\n");
    const afterNewFile = runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv);
    expect(afterNewFile.exitCode).toBe(0);
    expect(readLines(prebuildLog).slice(beforeNewFile)).toEqual([
      "exec expo prebuild --clean --platform ios",
    ]);

    const beforePatchEdit = readLines(prebuildLog).length;
    NodeFS.writeFileSync(patchFile, "--- a/a\n+++ b/a\n+changed\n");
    const afterPatchEdit = runForkScript(
      fixture,
      "scripts/fork/build-ios.sh",
      ["--stage"],
      buildEnv,
    );
    expect(afterPatchEdit.exitCode).toBe(0);
    expect(readLines(prebuildLog).slice(beforePatchEdit)).toEqual([
      "exec expo prebuild --clean --platform ios",
    ]);

    // 6. A directory symlink loop under a fingerprinted root must not fail the build.
    NodeFS.symlinkSync("..", NodePath.join(moduleIosDir, "zzz-loop"));
    const withLoopLink = runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv);
    expect(withLoopLink.exitCode).toBe(0);
    expect(withLoopLink.output).toContain("reusing cached prebuild");
  });

  it("scopes build-ios.sh prebuild_fingerprint to apps/mobile native/plugin/asset deps and logs xcodebuild to file", () => {
    const fixture = createFixture({ realBuildScript: true });
    const prebuildLog = NodePath.join(fixture.root, "prebuild.log");
    const xcodeFailFlag = NodePath.join(fixture.root, "xcode-fail");

    const seedPnpmPkg = (storeEntry: string, pkgName: string, files: Record<string, string>) => {
      const dir = NodePath.join(
        fixture.repo,
        "node_modules/.pnpm",
        storeEntry,
        "node_modules",
        pkgName,
      );
      NodeFS.mkdirSync(dir, { recursive: true });
      for (const [rel, content] of Object.entries(files)) {
        NodeFS.writeFileSync(NodePath.join(dir, rel), content);
      }
      return NodePath.join(fixture.repo, "node_modules/.pnpm", storeEntry);
    };

    // Seed native marker, package.json expo.plugin, app.config.ts asset, local archive, and pure-JS store entries.
    const audioStore58_11 = seedPnpmPkg("expo-audio@58.0.11", "expo-audio", {
      "expo-module.config.json": "{}\n",
    });
    const pluginStore1 = seedPnpmPkg("custom-expo-plugin@1.0.0", "custom-expo-plugin", {
      "package.json": JSON.stringify({ name: "custom-expo-plugin", expo: { plugin: "./plug.js" } }),
    });
    const helperStore1 = seedPnpmPkg("plist-helper@1.0.0", "plist-helper", {
      "package.json": '{"name":"plist-helper"}\n',
    });
    const fontStore1 = seedPnpmPkg(
      "@expo-google-fonts+dm-sans@0.4.1",
      "@expo-google-fonts/dm-sans",
      { "package.json": '{"name":"@expo-google-fonts/dm-sans"}\n' },
    );
    seedPnpmPkg("local-native@file+vendor+local-native.tgz", "local-native", {
      "expo-module.config.json": "{}\n",
    });
    const effectStore4_1_4 = seedPnpmPkg("effect@4.1.4", "effect", {
      "package.json": '{"name":"effect"}\n',
    });
    seedPnpmPkg("@cursor+sdk@1.4.0", "@cursor/sdk", {
      "package.json": '{"name":"@cursor/sdk"}\n',
    });
    NodeFS.writeFileSync(NodePath.join(fixture.repo, "node_modules/.modules.yaml"), "ok: true\n");

    const localArchive = NodePath.join(fixture.repo, "vendor/local-native.tgz");
    NodeFS.mkdirSync(NodePath.dirname(localArchive), { recursive: true });
    NodeFS.writeFileSync(localArchive, "archive-v1\n");

    NodeFS.writeFileSync(
      NodePath.join(fixture.repo, "apps/mobile/app.config.ts"),
      'export const font = "@expo-google-fonts/dm-sans/400Regular/DMSans_400Regular.ttf";\n',
    );
    const writeMobilePkg = (effectVer: string) =>
      NodeFS.writeFileSync(
        NodePath.join(fixture.repo, "apps/mobile/package.json"),
        JSON.stringify(
          {
            name: "@t3tools/mobile",
            version: "2.3.0",
            dependencies: {
              "expo-audio": "58.0.11",
              "custom-expo-plugin": "1.0.0",
              "@expo-google-fonts/dm-sans": "0.4.1",
              "local-native": "file:../../vendor/local-native.tgz",
              effect: effectVer,
            },
          },
          null,
          2,
        ) + "\n",
      );
    writeMobilePkg("4.1.4");

    const writeLockfile = (opts: {
      readonly audioVer: string;
      readonly audioIntegrity?: string;
      readonly pluginVer?: string;
      readonly helperVer?: string;
      readonly fontVer?: string;
      readonly effectVer: string;
      readonly serverVer: string;
    }) => {
      const audioIntegrity = opts.audioIntegrity ?? "sha512-aaa";
      const pluginVer = opts.pluginVer ?? "1.0.0";
      const helperVer = opts.helperVer ?? "1.0.0";
      const fontVer = opts.fontVer ?? "0.4.1";
      NodeFS.writeFileSync(
        NodePath.join(fixture.repo, "pnpm-lock.yaml"),
        [
          "lockfileVersion: '9.0'",
          "importers:",
          "  .:",
          "    dependencies: {}",
          "importers:",
          "  apps/mobile:",
          "    dependencies:",
          "      expo-audio:",
          `        specifier: ${opts.audioVer}`,
          `        version: ${opts.audioVer}`,
          "      custom-expo-plugin:",
          `        specifier: ${pluginVer}`,
          `        version: ${pluginVer}`,
          "      '@expo-google-fonts/dm-sans':",
          `        specifier: ${fontVer}`,
          `        version: ${fontVer}`,
          "      local-native:",
          "        specifier: file:../../vendor/local-native.tgz",
          "        version: file:vendor/local-native.tgz",
          "      effect:",
          `        specifier: ${opts.effectVer}`,
          `        version: ${opts.effectVer}`,
          "  apps/server:",
          "    dependencies:",
          "      '@cursor/sdk':",
          `        specifier: ${opts.serverVer}`,
          `        version: ${opts.serverVer}`,
          "packages:",
          `  expo-audio@${opts.audioVer}:`,
          `    resolution: {integrity: ${audioIntegrity}}`,
          `  custom-expo-plugin@${pluginVer}:`,
          "    resolution: {integrity: sha512-plugin}",
          `  plist-helper@${helperVer}:`,
          "    resolution: {integrity: sha512-helper}",
          `  '@expo-google-fonts/dm-sans@${fontVer}':`,
          "    resolution: {integrity: sha512-font}",
          "  'local-native@file:vendor/local-native.tgz':",
          "    resolution: {tarball: file:vendor/local-native.tgz}",
          `  effect@${opts.effectVer}:`,
          "    resolution: {integrity: sha512-effect}",
          `  '@cursor/sdk@${opts.serverVer}':`,
          "    resolution: {integrity: sha512-server}",
          "snapshots:",
          `  expo-audio@${opts.audioVer}: {}`,
          `  ? custom-expo-plugin@${pluginVer}`,
          "  : dependencies:",
          `      plist-helper: ${helperVer}`,
          `  plist-helper@${helperVer}: {}`,
          `  '@expo-google-fonts/dm-sans@${fontVer}': {}`,
          "  'local-native@file:vendor/local-native.tgz': {}",
          `  effect@${opts.effectVer}: {}`,
          `  '@cursor/sdk@${opts.serverVer}': {}`,
          "",
        ].join("\n"),
      );
    };
    writeLockfile({ audioVer: "58.0.11", effectVer: "4.1.4", serverVer: "1.4.0" });

    NodeFS.mkdirSync(NodePath.join(fixture.repo, "patches"), { recursive: true });
    const nativePatch = NodePath.join(fixture.repo, "patches/expo-audio@58.0.11.patch");
    const serverPatch = NodePath.join(fixture.repo, "patches/@cursor__sdk@1.4.0.patch");
    NodeFS.writeFileSync(nativePatch, "--- a/ios/Audio.swift\n+++ b/ios/Audio.swift\n");
    NodeFS.writeFileSync(serverPatch, "--- a/server.js\n+++ b/server.js\n");

    writeExecutable(
      NodePath.join(fixture.binDir, "vp"),
      `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = "install" ]; then
  touch node_modules/.modules.yaml
  exit 0
fi
echo "$*" >> "${prebuildLog}"
mkdir -p ios/T3CodeFork.xcworkspace ios/Pods
touch ios/Pods/Manifest.lock
`,
    );
    writeExecutable(
      NodePath.join(fixture.binDir, "xcodebuild"),
      `#!/usr/bin/env bash
set -euo pipefail
echo "XCODE_NOISE_LINE: compiling pods"
if [ -f "${xcodeFailFlag}" ]; then
  echo "XCODE_FATAL_ERROR: code sign failed" >&2
  exit 65
fi
app_dir="$FORK_STATE_DIR/ios-derived-data/Build/Products/Release-iphoneos/T3CodeFork.app"
mkdir -p "$app_dir"
cat >"$app_dir/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>2.3.0</string></dict></plist>
PLIST
`,
    );
    writeExecutable(NodePath.join(fixture.binDir, "node"), "#!/usr/bin/env bash\nexit 0\n");

    const buildEnv = { FORK_IOS_TEAM_ID: "TEAMTEST01" };
    const xcodeLogPath = NodePath.join(fixture.stateDir, "logs/ios-xcodebuild.log");

    // 1. Initial build runs prebuild and routes xcodebuild output to ios-xcodebuild.log.
    const first = runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv);
    expect(first.exitCode).toBe(0);
    expect(readLines(prebuildLog)).toHaveLength(1);
    expect(first.output).not.toContain("XCODE_NOISE_LINE");
    expect(NodeFS.readFileSync(xcodeLogPath, "utf8")).toContain("XCODE_NOISE_LINE");

    // 2. Bumping desktop/server lockfile deps and patches reuses cached prebuild.
    writeLockfile({ audioVer: "58.0.11", effectVer: "4.1.4", serverVer: "1.5.0" });
    NodeFS.writeFileSync(serverPatch, "--- a/server.js\n+++ b/server.js\n+updated\n");
    const afterServerBump = runForkScript(
      fixture,
      "scripts/fork/build-ios.sh",
      ["--stage"],
      buildEnv,
    );
    expect(afterServerBump.exitCode).toBe(0);
    expect(afterServerBump.output).toContain("reusing cached prebuild");
    expect(readLines(prebuildLog)).toHaveLength(1);

    // 3. Bumping a pure-JS mobile dependency (effect) with installed store dir reuses cached prebuild.
    NodeFS.rmSync(effectStore4_1_4, { recursive: true, force: true });
    seedPnpmPkg("effect@4.1.5", "effect", { "package.json": '{"name":"effect"}\n' });
    writeMobilePkg("4.1.5");
    writeLockfile({ audioVer: "58.0.11", effectVer: "4.1.5", serverVer: "1.5.0" });
    const afterPureJsBump = runForkScript(
      fixture,
      "scripts/fork/build-ios.sh",
      ["--stage"],
      buildEnv,
    );
    expect(afterPureJsBump.exitCode).toBe(0);
    expect(afterPureJsBump.output).toContain("reusing cached prebuild");
    expect(readLines(prebuildLog)).toHaveLength(1);

    // 4. Bumping a native mobile dependency (with installed store marker) invalidates the cache.
    NodeFS.rmSync(audioStore58_11, { recursive: true, force: true });
    seedPnpmPkg("expo-audio@58.0.12", "expo-audio", { "expo-module.config.json": "{}\n" });
    writeLockfile({ audioVer: "58.0.12", effectVer: "4.1.5", serverVer: "1.5.0" });
    const afterNativeBump = runForkScript(
      fixture,
      "scripts/fork/build-ios.sh",
      ["--stage"],
      buildEnv,
    );
    expect(afterNativeBump.exitCode).toBe(0);
    expect(readLines(prebuildLog)).toHaveLength(2);

    // 5. Changing lockfile resolution/integrity without changing version invalidates the cache.
    writeLockfile({
      audioVer: "58.0.12",
      audioIntegrity: "sha512-bbb",
      effectVer: "4.1.5",
      serverVer: "1.5.0",
    });
    expect(
      runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv).exitCode,
    ).toBe(0);
    expect(readLines(prebuildLog)).toHaveLength(3);

    // 6. Bumping a package with package.json expo.plugin invalidates the cache.
    NodeFS.rmSync(pluginStore1, { recursive: true, force: true });
    seedPnpmPkg("custom-expo-plugin@1.0.1", "custom-expo-plugin", {
      "package.json": JSON.stringify({ name: "custom-expo-plugin", expo: { plugin: "./plug.js" } }),
    });
    writeLockfile({
      audioVer: "58.0.12",
      audioIntegrity: "sha512-bbb",
      pluginVer: "1.0.1",
      effectVer: "4.1.5",
      serverVer: "1.5.0",
    });
    expect(
      runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv).exitCode,
    ).toBe(0);
    expect(readLines(prebuildLog)).toHaveLength(4);

    // 6b. Bumping a marker-free transitive dependency of a config plugin also invalidates the cache.
    NodeFS.rmSync(helperStore1, { recursive: true, force: true });
    seedPnpmPkg("plist-helper@1.0.1", "plist-helper", {
      "package.json": '{"name":"plist-helper"}\n',
    });
    writeLockfile({
      audioVer: "58.0.12",
      audioIntegrity: "sha512-bbb",
      pluginVer: "1.0.1",
      helperVer: "1.0.1",
      effectVer: "4.1.5",
      serverVer: "1.5.0",
    });
    expect(
      runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv).exitCode,
    ).toBe(0);
    expect(readLines(prebuildLog)).toHaveLength(5);

    // 7. Bumping a prebuild asset package referenced by app.config.ts (@expo-google-fonts/dm-sans) invalidates the cache.
    NodeFS.rmSync(fontStore1, { recursive: true, force: true });
    seedPnpmPkg("@expo-google-fonts+dm-sans@0.4.2", "@expo-google-fonts/dm-sans", {
      "package.json": '{"name":"@expo-google-fonts/dm-sans"}\n',
    });
    writeLockfile({
      audioVer: "58.0.12",
      audioIntegrity: "sha512-bbb",
      pluginVer: "1.0.1",
      helperVer: "1.0.1",
      fontVer: "0.4.2",
      effectVer: "4.1.5",
      serverVer: "1.5.0",
    });
    expect(
      runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv).exitCode,
    ).toBe(0);
    expect(readLines(prebuildLog)).toHaveLength(6);

    // 8. Replacing a local file: native archive in place invalidates the cache.
    NodeFS.writeFileSync(localArchive, "archive-v2\n");
    expect(
      runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv).exitCode,
    ).toBe(0);
    expect(readLines(prebuildLog)).toHaveLength(7);

    // 9. Editing a native mobile patch file invalidates the cache.
    NodeFS.writeFileSync(nativePatch, "--- a/ios/Audio.swift\n+++ b/ios/Audio.swift\n+fix\n");
    expect(
      runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv).exitCode,
    ).toBe(0);
    expect(readLines(prebuildLog)).toHaveLength(8);

    // 10. Changing an app-config process env variable invalidates the cache.
    expect(
      runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], {
        ...buildEnv,
        T3CODE_MOBILE_VERSION: "2.4.0",
      }).exitCode,
    ).toBe(0);
    expect(readLines(prebuildLog)).toHaveLength(9);

    // 11. On xcodebuild failure, build-ios.sh exits non-zero and prints the tail from ios-xcodebuild.log.
    NodeFS.writeFileSync(xcodeFailFlag, "1\n");
    const failed = runForkScript(fixture, "scripts/fork/build-ios.sh", ["--stage"], buildEnv);
    expect(failed.exitCode).toBe(1);
    expect(failed.output).toContain("XCODE_FATAL_ERROR: code sign failed");
    expect(failed.output).toContain("ios-xcodebuild.log");
  });

  it("exits promptly from scheduled update.sh when update-ios.sh spawns a detached daemon holding stdout/stderr", () => {
    const fixture = createFixture({ realUpdateScript: true });
    const head = gitHead(fixture.repo);
    const daemonPidFile = NodePath.join(fixture.root, "daemon.pid");

    NodeFS.writeFileSync(NodePath.join(fixture.stateDir, "last-sync"), `${FIXED_NOW}\n`);
    NodeFS.writeFileSync(NodePath.join(fixture.stateDir, "build-failed"), `${head}\n`);

    // Simulate SWBBuildService: a detached session leader that inherits stdout/stderr and stays alive.
    writeExecutable(
      NodePath.join(fixture.repo, "scripts/fork/update-ios.sh"),
      `#!/usr/bin/env bash
set -euo pipefail
echo "update-ios: stub start"
perl -MPOSIX=setsid -e '
  my $pid = fork();
  die "fork: $!" unless defined $pid;
  if ($pid) {
    open my $fh, ">", $ARGV[0] or die $!;
    print $fh "$pid\\n";
    close $fh;
    exit 0;
  }
  setsid();
  sleep 60;
' "${daemonPidFile}"
echo "update-ios: stub done"
`,
    );

    try {
      const result = runForkScript(
        fixture,
        "scripts/fork/update.sh",
        ["--scheduled"],
        { TEST_NOW_HOUR: "14" },
        10_000,
      );
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("update-ios: stub start");
      expect(result.output).toContain("update-ios: stub done");
      // Proves update.sh returned while the detached daemon was still alive holding its FDs.
      const daemonPid = NodeFS.readFileSync(daemonPidFile, "utf8").trim();
      expect(daemonPid).toMatch(/^\d+$/);
      expect(NodeChildProcess.spawnSync("kill", ["-0", daemonPid]).status).toBe(0);
      expect(
        NodeFS.readdirSync(NodePath.join(fixture.stateDir, "logs")).filter((name) =>
          name.startsWith("update-ios-run."),
        ),
      ).toEqual([]);
    } finally {
      if (NodeFS.existsSync(daemonPidFile)) {
        const daemonPid = NodeFS.readFileSync(daemonPidFile, "utf8").trim();
        if (/^\d+$/.test(daemonPid)) {
          NodeChildProcess.spawnSync("kill", ["-TERM", daemonPid]);
        }
      }
    }
  });

  it("serializes sync-upstream.sh with lockf, keeps sync-worktree warm, and runs verify commands in parallel", async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-sync-upstream-test-"));
    tempRoots.push(root);
    const upstreamBare = NodePath.join(root, "upstream.git");
    const upstreamWork = NodePath.join(root, "upstream-work");
    const repo = NodePath.join(root, "repo");
    const stateDir = NodePath.join(root, "state");
    const binDir = NodePath.join(root, "bin");
    const barrierFifo = NodePath.join(root, "barrier.fifo");
    const parallelFlag = NodePath.join(root, "saw-parallel");
    const failVerifyFlag = NodePath.join(root, "fail-verify");
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    const git = (cwd: string, args: string[]) =>
      NodeChildProcess.execFileSync("git", args, { cwd, env: gitEnv, stdio: "pipe" })
        .toString()
        .trim();

    NodeFS.mkdirSync(upstreamBare, { recursive: true });
    NodeFS.mkdirSync(upstreamWork, { recursive: true });
    NodeFS.mkdirSync(stateDir, { recursive: true });
    NodeFS.mkdirSync(binDir, { recursive: true });
    NodeChildProcess.execFileSync("mkfifo", [barrierFifo], { stdio: "pipe" });

    git(upstreamBare, ["init", "--bare", "-b", "main"]);
    git(upstreamWork, ["init", "-b", "main"]);
    git(upstreamWork, ["remote", "add", "origin", upstreamBare]);
    NodeFS.mkdirSync(NodePath.join(upstreamWork, "apps/mobile"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(upstreamWork, ".gitignore"), "node_modules/\n");
    NodeFS.writeFileSync(
      NodePath.join(upstreamWork, "apps/mobile/index.ts"),
      "export const v = 0;\n",
    );
    git(upstreamWork, ["add", "."]);
    git(upstreamWork, ["commit", "-m", "base"]);
    git(upstreamWork, ["push", "-u", "origin", "main"]);

    git(root, ["clone", upstreamBare, repo]);
    git(repo, ["remote", "rename", "origin", "upstream"]);
    git(repo, ["checkout", "-b", "pi-prompt-suggestions"]);
    NodeFS.mkdirSync(NodePath.join(repo, "scripts/fork"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(repo, "scripts/fork/config.sh"),
      NodeFS.readFileSync(CONFIG_SH, "utf8"),
    );
    writeExecutable(
      NodePath.join(repo, "scripts/fork/sync-upstream.sh"),
      NodeFS.readFileSync(SYNC_UPSTREAM_SH, "utf8"),
    );
    NodeFS.writeFileSync(NodePath.join(repo, "scripts/fork/owned-paths.txt"), "scripts/fork/\n");
    git(repo, ["add", "scripts/fork"]);
    git(repo, ["commit", "-m", "add fork scripts"]);

    // Stub vp: `vp i` seeds a gitignored marker; two verify commands rendezvous via a blocking FIFO (zero polling).
    writeExecutable(
      NodePath.join(binDir, "vp"),
      `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = "i" ]; then
  mkdir -p node_modules
  if [ ! -f node_modules/.warm-marker ]; then
    echo "seeded-on-first-run" > node_modules/.warm-marker
  fi
  exit 0
fi
if [ -f "${failVerifyFlag}" ]; then
  if [ "\${1:-}" = "run" ] && [ "\${2:-}" = "i18n:check" ]; then
    echo "I18N_CHECK_FAILED" >&2
    exit 1
  fi
  if [ "\${1:-}" = "test" ] && [ "\${2:-}" = "run" ] && [ "\${3:-}" = "--project" ] && [ "\${4:-}" = "react" ]; then
    echo "MOBILE_REACT_FAILED" >&2
    exit 1
  fi
  exit 0
fi
if [ "\${1:-}" = "run" ] && [ "\${2:-}" = "i18n:check" ]; then
  perl -e '
    $SIG{ALRM} = sub { die "FIFO_WRITE_TIMEOUT\\n" };
    alarm(5);
    open my $fh, ">", $ARGV[0] or die $!;
    print $fh "ready\\n";
    close $fh;
  ' "${barrierFifo}"
elif [ "\${1:-}" = "exec" ] && [ "\${2:-}" = "--fail-if-no-match" ]; then
  perl -e '
    $SIG{ALRM} = sub { die "FIFO_READ_TIMEOUT\\n" };
    alarm(5);
    open my $fh, "<", $ARGV[0] or die $!;
    my $line = <$fh>;
    close $fh;
    die "EMPTY_FIFO\\n" unless defined $line && $line =~ /ready/;
  ' "${barrierFifo}"
  echo "rendezvous" > "${parallelFlag}"
fi
`,
    );
    NodeFS.writeFileSync(NodePath.join(root, "vp-env.sh"), `PATH="${binDir}:$PATH"\n`, "utf8");

    let tagTimestamp = FIXED_NOW;
    const pushTag = (version: string, content: string) => {
      tagTimestamp += 60;
      const tagEnv = { ...gitEnv, GIT_COMMITTER_DATE: `${tagTimestamp} +0000` };
      NodeFS.writeFileSync(NodePath.join(upstreamWork, "apps/mobile/index.ts"), content);
      NodeChildProcess.execFileSync("git", ["add", "apps/mobile/index.ts"], {
        cwd: upstreamWork,
        env: tagEnv,
        stdio: "pipe",
      });
      NodeChildProcess.execFileSync("git", ["commit", "-m", `release ${version}`], {
        cwd: upstreamWork,
        env: tagEnv,
        stdio: "pipe",
      });
      NodeChildProcess.execFileSync("git", ["tag", "-a", version, "-m", version], {
        cwd: upstreamWork,
        env: tagEnv,
        stdio: "pipe",
      });
      git(upstreamWork, ["push", "origin", "main", version]);
    };

    const runSync = () =>
      runForkScript(
        {
          root,
          repo,
          stateDir,
          binDir,
          buildLog: "",
          installLog: "",
          pushLog: "",
          iosUpdateLog: "",
        },
        "scripts/fork/sync-upstream.sh",
        ["--no-push", "--no-assist"],
      );

    // 0. Holding sync-upstream.lock prevents overlapping syncs from touching the shared worktree.
    await withFileLock(NodePath.join(stateDir, "sync-upstream.lock"), () => {
      const busy = runSync();
      expect(busy.exitCode).toBe(75);
      expect(busy.output).toContain("sync: another sync is already running");
    });

    // 1. First sync merges tag 1, leaves sync-worktree warm, and requires parallel verify execution.
    pushTag("v0.1.0-nightly.20261125.1001", "export const v = 1;\n");
    const first = runSync();
    expect(first.exitCode).toBe(0);
    expect(first.output).toContain("v0.1.0-nightly.20261125.1001");
    expect(NodeFS.existsSync(parallelFlag)).toBe(true);
    const warmMarker = NodePath.join(stateDir, "sync-worktree/node_modules/.warm-marker");
    expect(NodeFS.readFileSync(warmMarker, "utf8").trim()).toBe("seeded-on-first-run");

    // 2. Second sync reuses the warm worktree (keeping gitignored node_modules) while cleaning untracked junk.
    NodeFS.writeFileSync(warmMarker, "preserved-across-syncs\n");
    const junkFile = NodePath.join(stateDir, "sync-worktree/stale-untracked.txt");
    NodeFS.writeFileSync(junkFile, "junk\n");
    NodeFS.rmSync(parallelFlag, { force: true });
    pushTag("v0.1.0-nightly.20261125.1002", "export const v = 2;\n");
    const second = runSync();
    expect(second.exitCode).toBe(0);
    expect(second.output).toContain("v0.1.0-nightly.20261125.1002");
    expect(NodeFS.readFileSync(warmMarker, "utf8").trim()).toBe("preserved-across-syncs");
    expect(NodeFS.existsSync(junkFile)).toBe(false);
    expect(NodeFS.existsSync(parallelFlag)).toBe(true);

    // 3. When multiple parallel verify commands fail, sync exits 1, keeps branch untouched, and reports all failures.
    const headBeforeFailure = gitHead(repo);
    NodeFS.writeFileSync(failVerifyFlag, "1\n");
    pushTag("v0.1.0-nightly.20261125.1003", "export const v = 3;\n");
    const third = runSync();
    expect(third.exitCode).toBe(1);
    expect(gitHead(repo)).toBe(headBeforeFailure);
    const reportText = NodeFS.readFileSync(NodePath.join(stateDir, "sync-report.txt"), "utf8");
    expect(reportText).toContain("I18N_CHECK_FAILED");
    expect(reportText).toContain("MOBILE_REACT_FAILED");
  });

  it("keeps last-sync scoped to scheduled daily syncs and enforces the 04:00 and 20h gates", () => {
    const fixture = createFixture({ realUpdateScript: true });
    const syncLog = NodePath.join(fixture.root, "sync.log");
    const syncFailFlag = NodePath.join(fixture.root, "sync-fail");
    const lastSyncPath = NodePath.join(fixture.stateDir, "last-sync");

    writeExecutable(
      NodePath.join(fixture.repo, "scripts/fork/sync-upstream.sh"),
      `#!/usr/bin/env bash
set -euo pipefail
echo "\${TEST_NOW_EPOCH:-0}" >> "${syncLog}"
if [ -f "${syncFailFlag}" ]; then
  exit 1
fi
`,
    );

    const day1At0430 = FIXED_NOW;
    NodeFS.writeFileSync(lastSyncPath, `${day1At0430}\n`);

    // 1. Manual runs (plain and --restart) sync now without shifting last-sync.
    const manualCheck = runForkScript(fixture, "scripts/fork/update.sh", [], {
      TEST_NOW_EPOCH: String(day1At0430 + 10 * 3600),
      TEST_NOW_HOUR: "14",
    });
    expect(manualCheck.exitCode).toBe(0);
    expect(readLines(syncLog)).toEqual([String(day1At0430 + 10 * 3600)]);
    expect(NodeFS.readFileSync(lastSyncPath, "utf8").trim()).toBe(String(day1At0430));

    const manualRestart = runForkScript(fixture, "scripts/fork/update.sh", ["--restart"], {
      TEST_NOW_EPOCH: String(day1At0430 + 10 * 3600 + 60),
      TEST_NOW_HOUR: "14",
    });
    expect(manualRestart.exitCode).toBe(0);
    expect(readLines(syncLog)).toHaveLength(2);
    expect(NodeFS.readFileSync(lastSyncPath, "utf8").trim()).toBe(String(day1At0430));

    // 2. Scheduled run before 04:00 skips daily sync even when age >= 20h.
    const pre0400 = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_EPOCH: String(day1At0430 + 23 * 3600),
      TEST_NOW_HOUR: "03",
    });
    expect(pre0400.exitCode).toBe(0);
    expect(readLines(syncLog)).toHaveLength(2);
    expect(NodeFS.readFileSync(lastSyncPath, "utf8").trim()).toBe(String(day1At0430));

    // 3. Scheduled run at 04:30 runs daily sync on time (unshifted by prior manual runs) and advances last-sync.
    const day2At0430 = day1At0430 + 24 * 3600;
    const day2Scheduled = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_EPOCH: String(day2At0430),
      TEST_NOW_HOUR: "04",
    });
    expect(day2Scheduled.exitCode).toBe(0);
    expect(readLines(syncLog)).toHaveLength(3);
    expect(NodeFS.readFileSync(lastSyncPath, "utf8").trim()).toBe(String(day2At0430));

    // 4. Cooldown boundary: 19h59m59s skips; 20h00m00s (with leading-zero hour 08) runs and updates last-sync.
    const justUnder20h = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_EPOCH: String(day2At0430 + 20 * 3600 - 1),
      TEST_NOW_HOUR: "08",
    });
    expect(justUnder20h.exitCode).toBe(0);
    expect(readLines(syncLog)).toHaveLength(3);
    expect(NodeFS.readFileSync(lastSyncPath, "utf8").trim()).toBe(String(day2At0430));

    const exact20h = day2At0430 + 20 * 3600;
    const at20h = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_EPOCH: String(exact20h),
      TEST_NOW_HOUR: "08",
    });
    expect(at20h.exitCode).toBe(0);
    expect(readLines(syncLog)).toHaveLength(4);
    expect(NodeFS.readFileSync(lastSyncPath, "utf8").trim()).toBe(String(exact20h));

    // 5. Failed manual --restart sync exits 1 without Bark push or advancing last-sync;
    //    failed scheduled daily sync alerts once and stamps last-sync so the next hour does not re-alert.
    NodeFS.writeFileSync(syncFailFlag, "1\n");
    const manualFail = runForkScript(fixture, "scripts/fork/update.sh", ["--restart"], {
      TEST_NOW_EPOCH: String(exact20h + 3600),
      TEST_NOW_HOUR: "09",
    });
    expect(manualFail.exitCode).toBe(1);
    expect(readLines(syncLog)).toHaveLength(5);
    expect(NodeFS.readFileSync(lastSyncPath, "utf8").trim()).toBe(String(exact20h));
    expect(readLines(fixture.pushLog).filter((line) => line.includes("--event fehler"))).toEqual(
      [],
    );

    const day3FailedEpoch = exact20h + 20 * 3600;
    const scheduledFail = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_EPOCH: String(day3FailedEpoch),
      TEST_NOW_HOUR: "04",
    });
    expect(scheduledFail.exitCode).toBe(1);
    expect(readLines(syncLog)).toHaveLength(6);
    expect(NodeFS.readFileSync(lastSyncPath, "utf8").trim()).toBe(String(day3FailedEpoch));
    expect(
      readLines(fixture.pushLog).filter((line) => line.includes("--event fehler")),
    ).toHaveLength(1);

    const scheduledAfterFail = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_EPOCH: String(day3FailedEpoch + 3600),
      TEST_NOW_HOUR: "05",
    });
    expect(scheduledAfterFail.exitCode).toBe(0);
    expect(readLines(syncLog)).toHaveLength(6);
    expect(
      readLines(fixture.pushLog).filter((line) => line.includes("--event fehler")),
    ).toHaveLength(1);
  });

  it("excludes detached ELECTRON_RUN_AS_NODE helpers from fork_app_pids while preserving real multi-instance detection", () => {
    const fixture = createFixture({ realUpdateScript: true });
    const appPath = NodePath.join(fixture.root, "installed/T3 Code (Fork).app");
    const exe = `${appPath}/Contents/MacOS/T3 Code (Nightly)`;

    writeExecutable(
      NodePath.join(fixture.binDir, "ps"),
      `#!/usr/bin/env bash
if [ "$1" = "-axo" ] && [ "$2" = "pid=,ppid=,comm=" ]; then
  printf '101 1 %s\\n' "${exe}"
  printf '102 1 %s\\n' "${exe}"
  printf '103 101 %s\\n' "${exe}"
  printf '104 1 %s\\n' "${exe}"
  printf '105 1 %s\\n' "${exe}"
  printf '106 1 %s\\n' "${exe}"
  exit 0
fi
if [ "$1" = "eww" ] && [ "$2" = "-o" ] && [ "$3" = "command=" ] && [ "$4" = "-p" ]; then
  case "$5" in
    101) printf '%s USER=fabi T3CODE_HOME=/Users/fabi/.t3\\n' "${exe}" ;;
    102) printf '%s /Users/fabi/.t3/tools/agent-device/daemon.js ELECTRON_RUN_AS_NODE=1\\n' "${exe}" ;;
    104)
      if [ "\${TEST_SECOND_GUI:-0}" = "1" ]; then
        printf '%s ELECTRON_RUN_AS_NODE= T3CODE_HOME=/Users/fabi/.t3-alt\\n' "${exe}"
      else
        printf '%s /Users/fabi/.t3/bin/t3 ELECTRON_RUN_AS_NODE=0\\n' "${exe}"
      fi
      ;;
    105) exit 1 ;;
    106) printf '%s /Users/fabi/.t3/bin/t3 ELECTRON_RUN_AS_NODE=true\\n' "${exe}" ;;
  esac
  exit 0
fi
exec /bin/ps "$@"
`,
    );

    const single = NodeChildProcess.execFileSync(
      "/bin/bash",
      ["-euo", "pipefail", "-c", ". scripts/fork/config.sh; fork_app_pids"],
      {
        cwd: fixture.repo,
        env: {
          ...process.env,
          PATH: `${fixture.binDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
          VP_ENV: NodePath.join(fixture.root, "vp-env.sh"),
          FORK_STATE_DIR: fixture.stateDir,
          FORK_APP_PATH: appPath,
          TEST_SECOND_GUI: "0",
        },
        encoding: "utf8",
      },
    )
      .trim()
      .split("\n")
      .filter(Boolean);
    expect(single).toEqual(["101"]);

    const multi = NodeChildProcess.execFileSync(
      "/bin/bash",
      ["-euo", "pipefail", "-c", ". scripts/fork/config.sh; fork_app_pids"],
      {
        cwd: fixture.repo,
        env: {
          ...process.env,
          PATH: `${fixture.binDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
          VP_ENV: NodePath.join(fixture.root, "vp-env.sh"),
          FORK_STATE_DIR: fixture.stateDir,
          FORK_APP_PATH: appPath,
          TEST_SECOND_GUI: "1",
        },
        encoding: "utf8",
      },
    )
      .trim()
      .split("\n")
      .filter(Boolean);
    expect(multi).toEqual(["101", "104"]);
  });

  it("restarts and installs a staged build directly via manual-update.sh --restart without re-syncing or re-fetching", () => {
    const fixture = createFixture({ realUpdateScript: true });
    writeExecutable(
      NodePath.join(fixture.repo, "scripts/fork/manual-update.sh"),
      NodeFS.readFileSync(MANUAL_UPDATE_SH, "utf8"),
    );

    const appPath = NodePath.join(fixture.root, "installed/T3 Code (Fork).app");
    const stagedPath = NodePath.join(fixture.stateDir, "staged/T3 Code (Fork).app");
    const exe = `${appPath}/Contents/MacOS/T3 Code (Nightly)`;
    const appHome = NodePath.join(fixture.root, "t3-home");
    const syncLog = NodePath.join(fixture.root, "sync.log");
    const fetchLog = NodePath.join(fixture.root, "fetch.log");
    const relaunchLog = NodePath.join(fixture.root, "relaunch.log");
    const restartProgressLog = NodePath.join(fixture.root, "restart-progress.log");

    const headCommit = NodeChildProcess.execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: fixture.repo,
      encoding: "utf8",
    }).trim();
    writeFakeMacAppBundle(
      appPath,
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "0.1.14-nightly.20261130.5492",
    );
    writeFakeMacAppBundle(stagedPath, headCommit, "0.1.14-nightly.20261201.5564");

    writeExecutable(
      NodePath.join(fixture.repo, "scripts/fork/sync-upstream.sh"),
      `#!/usr/bin/env bash
echo "sync" >> "${syncLog}"
exit 0
`,
    );
    writeExecutable(
      NodePath.join(fixture.repo, "scripts/fork/fetch-app.sh"),
      `#!/usr/bin/env bash
echo "fetch $*" >> "${fetchLog}"
exit 1
`,
    );
    writeExecutable(
      NodePath.join(fixture.binDir, "sqlite3"),
      `#!/usr/bin/env bash
echo "2"
`,
    );
    writeExecutable(
      NodePath.join(fixture.binDir, "env"),
      `#!/usr/bin/env bash
if [[ " $* " == *" open -g -a "* ]]; then
  echo "$*" >> "${relaunchLog}"
  exit 0
fi
exec /usr/bin/env "$@"
`,
    );

    // Spawn via a short-lived shell so launchd reaps the process immediately on SIGTERM (no zombie during execFileSync).
    const appPid = NodeChildProcess.execFileSync(
      "/bin/sh",
      ["-c", "/bin/sleep 60 </dev/null >/dev/null 2>&1 & echo $!"],
      { encoding: "utf8" },
    ).trim();
    try {
      expect(Number(appPid)).toBeGreaterThan(0);

      writeExecutable(
        NodePath.join(fixture.binDir, "ps"),
        `#!/usr/bin/env bash
if [ -f "${fixture.stateDir}/manual-progress.restart-1" ]; then
  cat "${fixture.stateDir}/manual-progress.restart-1" >> "${restartProgressLog}"
fi
if [ "$1" = "-axo" ] && [ "$2" = "comm=" ]; then
  if kill -0 ${appPid} 2>/dev/null; then
    printf '%s\\n' "${exe}"
    printf '%s\\n' "${exe}"
  fi
  exit 0
fi
if [ "$1" = "-axo" ] && [ "$2" = "pid=,ppid=,comm=" ]; then
  if kill -0 ${appPid} 2>/dev/null; then
    printf '%s 1 %s\\n' "${appPid}" "${exe}"
    printf '999999 1 %s\\n' "${exe}"
  fi
  exit 0
fi
if [ "$1" = "eww" ] && [ "$2" = "-o" ] && [ "$3" = "command=" ] && [ "$4" = "-p" ]; then
  case "$5" in
    ${appPid}) printf '%s T3CODE_HOME=%s USER=fabi\\n' "${exe}" "${appHome}" ;;
    999999) printf '%s agent-device/daemon.js ELECTRON_RUN_AS_NODE=1\\n' "${exe}" ;;
  esac
  exit 0
fi
exec /bin/ps "$@"
`,
      );

      // 1. Initial check reports waiting with the real active run count (2) despite the detached helper.
      const checkRun = runForkScript(fixture, "scripts/fork/manual-update.sh", [], {
        MANUAL_RUN_ID: "check-1",
      });
      expect(checkRun.exitCode).toBe(0);
      expect(readLines(syncLog)).toEqual(["sync"]);
      expect(checkRun.output.trim()).toContain(
        "status=waiting version=0.1.14-nightly.20261201.5564 current=0.1.14-nightly.20261130.5492 runs=2",
      );

      // 2. Clicking "Jetzt neu starten" runs manual-update.sh --restart -> update.sh --install-only --restart:
      //    no second sync/build, stops the single GUI PID, installs staged app, and relaunches on its T3CODE_HOME.
      const restartRun = runForkScript(fixture, "scripts/fork/manual-update.sh", ["--restart"], {
        MANUAL_RUN_ID: "restart-1",
      });
      expect(restartRun.exitCode).toBe(0);
      expect(readLines(syncLog)).toEqual(["sync"]);
      expect(readLines(fixture.buildLog)).toEqual([]);
      expect(restartRun.output.trim()).toContain(
        "status=installed version=0.1.14-nightly.20261201.5564 current=0.1.14-nightly.20261130.5492",
      );
      expect(NodeFS.existsSync(stagedPath)).toBe(false);
      expect(readLines(relaunchLog)).toHaveLength(1);
      expect(readLines(relaunchLog)[0]).toContain(`T3CODE_HOME=${appHome}`);
      expect(readLines(relaunchLog)[0]).toContain(`open -g -a ${appPath}`);

      // Verify update.log recorded the restart without a second daily sync line.
      const updateLog = NodeFS.readFileSync(
        NodePath.join(fixture.stateDir, "logs/update.log"),
        "utf8",
      );
      const afterRestartMarker = updateLog.split("update: manual run (--restart)")[1] ?? "";
      expect(afterRestartMarker).not.toContain("update: daily sync and build");
      expect(afterRestartMarker).toContain(`update: restarting T3 Code (Fork) on ${appHome}`);
      expect(afterRestartMarker).toContain("update: installed 0.1.14-nightly.20261201.5564");

      // 3. On a fetching Mac (FORK_BUILD_HOST set), --install-only --restart skips both move-scripts SSH and fetch-app.sh.
      writeFakeMacAppBundle(
        stagedPath,
        "cccccccccccccccccccccccccccccccccccccccc",
        "0.1.14-nightly.20261202.5600",
      );
      const fetchHostRestart = runForkScript(
        fixture,
        "scripts/fork/manual-update.sh",
        ["--restart"],
        {
          MANUAL_RUN_ID: "fetch-restart-1",
          FORK_BUILD_HOST: "mac-mini",
        },
      );
      expect(fetchHostRestart.exitCode).toBe(0);
      expect(readLines(fetchLog)).toEqual([]);
      expect(fetchHostRestart.output.trim()).toContain(
        "status=installed version=0.1.14-nightly.20261202.5600 current=0.1.14-nightly.20261201.5564",
      );
      const observedRestartProgress = readLines(restartProgressLog);
      expect(observedRestartProgress.length).toBeGreaterThan(0);
      expect(observedRestartProgress.every((line) => line.startsWith("4|"))).toBe(true);
    } finally {
      try {
        process.kill(Number(appPid), "SIGKILL");
      } catch {
        // already exited on SIGTERM
      }
    }
  });

  it("fails explicitly on --restart when restart cannot proceed and relaunches if Electron exited while a helper lingered", () => {
    const fixture = createFixture({ realUpdateScript: true });
    writeExecutable(
      NodePath.join(fixture.repo, "scripts/fork/manual-update.sh"),
      NodeFS.readFileSync(MANUAL_UPDATE_SH, "utf8"),
    );

    const appPath = NodePath.join(fixture.root, "installed/T3 Code (Fork).app");
    const stagedPath = NodePath.join(fixture.stateDir, "staged/T3 Code (Fork).app");
    const exe = `${appPath}/Contents/MacOS/T3 Code (Nightly)`;
    const relaunchLog = NodePath.join(fixture.root, "relaunch.log");

    const headCommit = NodeChildProcess.execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: fixture.repo,
      encoding: "utf8",
    }).trim();
    writeFakeMacAppBundle(
      appPath,
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "0.1.14-nightly.20261130.5492",
    );
    writeFakeMacAppBundle(stagedPath, headCommit, "0.1.14-nightly.20261201.5564");

    writeExecutable(NodePath.join(fixture.binDir, "sleep"), "#!/usr/bin/env bash\nexit 0\n");
    writeExecutable(
      NodePath.join(fixture.binDir, "env"),
      `#!/usr/bin/env bash
if [[ " $* " == *" open -g -a "* ]]; then
  echo "$*" >> "${relaunchLog}"
  exit 0
fi
exec /usr/bin/env "$@"
`,
    );

    // Case A: Two genuine GUI instances running -> manual-update.sh --restart reports failed instead of looping waiting.
    writeExecutable(
      NodePath.join(fixture.binDir, "ps"),
      `#!/usr/bin/env bash
if [ "$1" = "-axo" ] && [ "$2" = "comm=" ]; then
  printf '%s\\n%s\\n' "${exe}" "${exe}"
  exit 0
fi
if [ "$1" = "-axo" ] && [ "$2" = "pid=,ppid=,comm=" ]; then
  printf '201 1 %s\\n202 1 %s\\n' "${exe}" "${exe}"
  exit 0
fi
if [ "$1" = "eww" ] && [ "$2" = "-o" ] && [ "$3" = "command=" ] && [ "$4" = "-p" ]; then
  printf '%s USER=fabi\\n' "${exe}"
  exit 0
fi
exec /bin/ps "$@"
`,
    );
    const multiRun = runForkScript(fixture, "scripts/fork/manual-update.sh", ["--restart"], {
      MANUAL_RUN_ID: "multi-1",
    });
    expect(multiRun.exitCode).toBe(0);
    expect(multiRun.output.trim()).toContain("status=failed");
    const logAfterMulti = NodeFS.readFileSync(
      NodePath.join(fixture.stateDir, "logs/update.log"),
      "utf8",
    );
    expect(logAfterMulti).toContain(
      "could not restart T3 Code (Fork): 2 app instances are running",
    );

    // Case B: Electron exits on SIGTERM, but a lingering helper still keeps fork_app_running true ->
    // fails cleanly AND relaunches Electron so the user's app is not left closed.
    const appPid = NodeChildProcess.execFileSync(
      "/bin/sh",
      ["-c", "/bin/sleep 60 </dev/null >/dev/null 2>&1 & echo $!"],
      { encoding: "utf8" },
    ).trim();
    try {
      expect(Number(appPid)).toBeGreaterThan(0);
      writeExecutable(
        NodePath.join(fixture.binDir, "ps"),
        `#!/usr/bin/env bash
if [ "$1" = "-axo" ] && [ "$2" = "comm=" ]; then
  printf '%s\\n' "${exe}"
  exit 0
fi
if [ "$1" = "-axo" ] && [ "$2" = "pid=,ppid=,comm=" ]; then
  if kill -0 ${appPid} 2>/dev/null; then
    printf '%s 1 %s\\n' "${appPid}" "${exe}"
  fi
  printf '888888 1 %s\\n' "${exe}"
  exit 0
fi
if [ "$1" = "eww" ] && [ "$2" = "-o" ] && [ "$3" = "command=" ] && [ "$4" = "-p" ]; then
  case "$5" in
    ${appPid}) printf '%s USER=fabi\\n' "${exe}" ;;
    888888) printf '%s helper.js ELECTRON_RUN_AS_NODE=1\\n' "${exe}" ;;
  esac
  exit 0
fi
exec /bin/ps "$@"
`,
      );
      const lingerRun = runForkScript(fixture, "scripts/fork/update.sh", [
        "--install-only",
        "--restart",
      ]);
      expect(lingerRun.exitCode).toBe(1);
      expect(lingerRun.output).toContain(
        "could not install T3 Code (Fork): another process still uses the app bundle",
      );
      expect(readLines(relaunchLog)).toHaveLength(1);

      // Case C: Helper exits right after stop_app's 60th check (before the install check) ->
      // update installs cleanly with exit 0 and relaunches instead of reporting failure.
      const latePid = NodeChildProcess.execFileSync(
        "/bin/sh",
        ["-c", "/bin/sleep 60 </dev/null >/dev/null 2>&1 & echo $!"],
        { encoding: "utf8" },
      ).trim();
      const pollCountFile = NodePath.join(fixture.root, "poll-count");
      try {
        expect(Number(latePid)).toBeGreaterThan(0);
        writeExecutable(
          NodePath.join(fixture.binDir, "ps"),
          `#!/usr/bin/env bash
if [ "$1" = "-axo" ] && [ "$2" = "comm=" ]; then
  n=$(($(cat "${pollCountFile}" 2>/dev/null || echo 0) + 1))
  echo "$n" >"${pollCountFile}"
  # Stay running through stop_app's 60 polls (2 attempts x 30), then exit before the install check.
  if [ "$n" -le 60 ]; then
    printf '%s\\n' "${exe}"
  fi
  exit 0
fi
if [ "$1" = "-axo" ] && [ "$2" = "pid=,ppid=,comm=" ]; then
  if kill -0 ${latePid} 2>/dev/null; then
    printf '%s 1 %s\\n' "${latePid}" "${exe}"
  fi
  exit 0
fi
if [ "$1" = "eww" ] && [ "$2" = "-o" ] && [ "$3" = "command=" ] && [ "$4" = "-p" ]; then
  printf '%s USER=fabi\\n' "${exe}"
  exit 0
fi
exec /bin/ps "$@"
`,
        );
        const lateInstallRun = runForkScript(
          fixture,
          "scripts/fork/manual-update.sh",
          ["--restart"],
          { MANUAL_RUN_ID: "late-exit-1" },
        );
        expect(lateInstallRun.exitCode).toBe(0);
        expect(lateInstallRun.output.trim()).toContain(
          "status=installed version=0.1.14-nightly.20261201.5564 current=0.1.14-nightly.20261130.5492",
        );
        expect(NodeFS.existsSync(stagedPath)).toBe(false);
        expect(readLines(relaunchLog)).toHaveLength(2);
      } finally {
        try {
          process.kill(Number(latePid), "SIGKILL");
        } catch {
          // already exited on SIGTERM
        }
      }

      // Case D: App exits right after the pre-copy check (skipped ditto) ->
      // update must not attempt to swap a missing $incoming directory.
      writeFakeMacAppBundle(
        stagedPath,
        "dddddddddddddddddddddddddddddddddddddddd",
        "0.1.14-nightly.20261202.5601",
      );
      const betweenChecksPollFile = NodePath.join(fixture.root, "between-checks-poll");
      writeExecutable(
        NodePath.join(fixture.binDir, "ps"),
        `#!/usr/bin/env bash
if [ "$1" = "-axo" ] && [ "$2" = "comm=" ]; then
  n=$(($(cat "${betweenChecksPollFile}" 2>/dev/null || echo 0) + 1))
  echo "$n" >"${betweenChecksPollFile}"
  if [ "$n" -eq 1 ]; then
    printf '%s\\n' "${exe}"
  fi
  exit 0
fi
if [ "$1" = "-axo" ] && [ "$2" = "pid=,ppid=,comm=" ]; then
  exit 0
fi
exec /bin/ps "$@"
`,
      );
      const betweenChecksRun = runForkScript(fixture, "scripts/fork/update.sh", ["--install-only"]);
      expect(betweenChecksRun.exitCode).toBe(0);
      expect(betweenChecksRun.output).not.toContain("could not move the new build into place");
      expect(NodeFS.existsSync(appPath)).toBe(true);
      expect(NodeFS.existsSync(stagedPath)).toBe(true);
    } finally {
      try {
        process.kill(Number(appPid), "SIGKILL");
      } catch {
        // already exited on SIGTERM
      }
    }
  });

  it("resolves build-host staged app against remote $HOME when client and build Mac usernames differ", () => {
    const fixture = createFixture({ realUpdateScript: true });
    writeExecutable(
      NodePath.join(fixture.repo, "scripts/fork/fetch-app.sh"),
      NodeFS.readFileSync(FETCH_APP_SH, "utf8"),
    );

    const localHome = NodePath.join(fixture.root, "Users/schwieche");
    const remoteHome = NodePath.join(fixture.root, "Users/fabi");
    const localStateDir = NodePath.join(localHome, "workspace/t3code-fork-build");
    const remoteStagedApp = NodePath.join(
      remoteHome,
      "workspace/t3code-fork-build/staged/T3 Code (Fork).app",
    );
    const stagedCommit = "1111111111111111111111111111111111111111";
    const installedCommit = "2222222222222222222222222222222222222222";
    const sharedAppsDir = NodePath.join(fixture.root, "Applications");
    const sharedAppPath = NodePath.join(sharedAppsDir, "T3 Code (Fork).app");
    const rsyncLog = NodePath.join(fixture.root, "rsync.log");

    NodeFS.mkdirSync(localHome, { recursive: true });
    writeFakeMacAppBundle(remoteStagedApp, stagedCommit, "0.1.14-nightly.20261204.5695");
    writeFakeMacAppBundle(sharedAppPath, installedCommit, "0.1.14-nightly.20261204.5690");

    // Stub ssh so the remote probe runs with HOME=remoteHome (simulating fabi@mac-mini).
    writeExecutable(
      NodePath.join(fixture.binDir, "ssh"),
      `#!/usr/bin/env bash
set -euo pipefail
while [ $# -gt 0 ]; do
  case "$1" in
    -o) shift 2 ;;
    *) break ;;
  esac
done
host="$1"
shift
[ "$host" = "mac-mini" ] || exit 255
HOME="${remoteHome}" /bin/sh -c "$1"
`,
    );
    writeExecutable(
      NodePath.join(fixture.binDir, "rsync"),
      `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "${rsyncLog}"
src=""
dst=""
for arg in "$@"; do
  src="$dst"
  dst="$arg"
done
# Strip "mac-mini:" prefix and unescape shell-quoted remote path.
remote_quoted="\${src#mac-mini:}"
eval "remote_path=$remote_quoted"
cp -R "\${remote_path%/}/." "\${dst%/}/"
`,
    );
    writeExecutable(NodePath.join(fixture.binDir, "codesign"), "#!/usr/bin/env bash\nexit 0\n");

    const env = {
      HOME: localHome,
      FORK_STATE_DIR: localStateDir,
      FORK_APP_PATH: sharedAppPath,
      FORK_BUILD_HOST: "mac-mini",
    };

    // 1. --commit finds the build host's staged app under remoteHome (not the older installed app).
    const commitRun = runForkScript(fixture, "scripts/fork/fetch-app.sh", ["--commit"], env);
    expect(commitRun.exitCode).toBe(0);
    expect(commitRun.output.trim()).toBe(stagedCommit);

    // 2. Full fetch copies the remote staged app into localStateDir/staged/.
    const fetchRun = runForkScript(fixture, "scripts/fork/fetch-app.sh", [], env);
    expect(fetchRun.exitCode).toBe(0);
    const localStagedInfo = NodePath.join(
      localStateDir,
      "staged/T3 Code (Fork).app/Contents/Info.plist",
    );
    expect(NodeFS.existsSync(localStagedInfo)).toBe(true);
    expect(NodeFS.readFileSync(localStagedInfo, "utf8")).toContain(stagedCommit);
    expect(readLines(rsyncLog)[0]).toContain("Users/fabi/workspace/t3code-fork-build/staged");
  });

  it("updates @kliebhan/pi-prompt-autocomplete when a newer version is published without downgrading or blocking install-only runs", () => {
    const fixture = createFixture({ realUpdateScript: true });
    const piNpmDir = NodePath.join(fixture.root, "pi-npm");
    const pkgDir = NodePath.join(piNpmDir, "node_modules/@kliebhan/pi-prompt-autocomplete");
    const pkgJson = NodePath.join(pkgDir, "package.json");
    const curlLog = NodePath.join(fixture.root, "curl.log");
    const npmLog = NodePath.join(fixture.root, "npm.log");
    const registryVersionFile = NodePath.join(fixture.root, "registry-version");

    NodeFS.mkdirSync(pkgDir, { recursive: true });
    const writeInstalledVersion = (version: string) => {
      NodeFS.writeFileSync(
        pkgJson,
        JSON.stringify({ name: "@kliebhan/pi-prompt-autocomplete", version }),
      );
    };
    writeInstalledVersion("0.8.0");
    NodeFS.writeFileSync(registryVersionFile, "0.9.0\n");

    writeExecutable(
      NodePath.join(fixture.binDir, "curl"),
      `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "${curlLog}"
version="$(cat "${registryVersionFile}")"
if [ "$version" = "OFFLINE" ]; then
  exit 28
fi
printf '{"name":"@kliebhan/pi-prompt-autocomplete","version":"%s"}\\n' "$version"
`,
    );
    writeExecutable(
      NodePath.join(fixture.binDir, "npm"),
      `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "${npmLog}"
if [ "\${TEST_NPM_FAIL:-0}" = "1" ]; then
  exit 1
fi
latest="$(cat "${registryVersionFile}")"
printf '{"name":"@kliebhan/pi-prompt-autocomplete","version":"%s"}\\n' "$latest" > "${pkgJson}"
`,
    );

    // 1. Outdated installed version upgrades to the newer registry version.
    const upgradeRun = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_HOUR: "14",
      FORK_PI_NPM_DIR: piNpmDir,
    });
    expect(upgradeRun.exitCode).toBe(0);
    expect(upgradeRun.output).toContain(
      "update: updated @kliebhan/pi-prompt-autocomplete 0.8.0 -> 0.9.0",
    );
    expect(readLines(npmLog)).toHaveLength(1);
    expect(readLines(npmLog)[0]).toContain("@kliebhan/pi-prompt-autocomplete@0.9.0");

    // 2. Already current -> curl checks once, npm is NOT spawned.
    const currentRun = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_HOUR: "14",
      FORK_PI_NPM_DIR: piNpmDir,
    });
    expect(currentRun.exitCode).toBe(0);
    expect(readLines(npmLog)).toHaveLength(1);

    // 3. Newer local prerelease (0.10.0-beta.1 vs registry 0.9.0) -> never downgrades.
    writeInstalledVersion("0.10.0-beta.1");
    const noDowngradeRun = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_HOUR: "14",
      FORK_PI_NPM_DIR: piNpmDir,
    });
    expect(noDowngradeRun.exitCode).toBe(0);
    expect(readLines(npmLog)).toHaveLength(1);

    // 4. Offline registry or failed npm install never fails update.sh.
    writeInstalledVersion("0.8.0");
    NodeFS.writeFileSync(registryVersionFile, "OFFLINE\n");
    const offlineRun = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_HOUR: "14",
      FORK_PI_NPM_DIR: piNpmDir,
    });
    expect(offlineRun.exitCode).toBe(0);
    expect(readLines(npmLog)).toHaveLength(1);

    NodeFS.writeFileSync(registryVersionFile, "0.9.0\n");
    const npmFailRun = runForkScript(fixture, "scripts/fork/update.sh", ["--scheduled"], {
      TEST_NOW_HOUR: "14",
      FORK_PI_NPM_DIR: piNpmDir,
      TEST_NPM_FAIL: "1",
    });
    expect(npmFailRun.exitCode).toBe(0);
    expect(npmFailRun.output).toContain(
      "update: could not update @kliebhan/pi-prompt-autocomplete from 0.8.0 to 0.9.0",
    );

    // 5. --install-only skips curl and npm completely.
    const curlCountBefore = readLines(curlLog).length;
    const npmCountBefore = readLines(npmLog).length;
    const installOnlyRun = runForkScript(fixture, "scripts/fork/update.sh", ["--install-only"], {
      TEST_NOW_HOUR: "14",
      FORK_PI_NPM_DIR: piNpmDir,
    });
    expect(installOnlyRun.exitCode).toBe(0);
    expect(readLines(curlLog)).toHaveLength(curlCountBefore);
    expect(readLines(npmLog)).toHaveLength(npmCountBefore);
  });

  it("retries interrupted rsync copies once after re-probing and exits 0 when the build host goes offline", () => {
    const fixture = createFixture({ realUpdateScript: true });
    writeExecutable(
      NodePath.join(fixture.repo, "scripts/fork/fetch-app.sh"),
      NodeFS.readFileSync(FETCH_APP_SH, "utf8"),
    );

    const localHome = NodePath.join(fixture.root, "Users/schwieche");
    const remoteHome = NodePath.join(fixture.root, "Users/fabi");
    const localStateDir = NodePath.join(localHome, "workspace/t3code-fork-build");
    const remoteStagedApp = NodePath.join(
      remoteHome,
      "workspace/t3code-fork-build/staged/T3 Code (Fork).app",
    );
    const remoteInstalledApp = NodePath.join(remoteHome, "Applications/T3 Code (Fork).app");
    const sharedAppsDir = NodePath.join(fixture.root, "Applications");
    const sharedAppPath = NodePath.join(sharedAppsDir, "T3 Code (Fork).app");
    const installedCommit = "1111111111111111111111111111111111111111";
    const nextCommit = "2222222222222222222222222222222222222222";
    const rsyncLog = NodePath.join(fixture.root, "rsync-retry.log");
    const rsyncCountFile = NodePath.join(fixture.root, "rsync-count");
    const sshCountFile = NodePath.join(fixture.root, "ssh-count");
    const sshModeFile = NodePath.join(fixture.root, "ssh-mode");
    const rsyncModeFile = NodePath.join(fixture.root, "rsync-mode");

    NodeFS.mkdirSync(localHome, { recursive: true });
    writeFakeMacAppBundle(sharedAppPath, installedCommit, "0.1.15-nightly.20261205.5786");
    writeFakeMacAppBundle(remoteStagedApp, nextCommit, "0.1.15-nightly.20261206.5812");
    writeFakeMacAppBundle(remoteInstalledApp, nextCommit, "0.1.15-nightly.20261206.5812");

    writeExecutable(
      NodePath.join(fixture.binDir, "ssh"),
      `#!/usr/bin/env bash
set -euo pipefail
while [ $# -gt 0 ]; do
  case "$1" in
    -o) shift 2 ;;
    *) break ;;
  esac
done
host="$1"
shift
[ "$host" = "mac-mini" ] || exit 255
n=$(($(cat "${sshCountFile}" 2>/dev/null || echo 0) + 1))
echo "$n" >"${sshCountFile}"
mode="$(cat "${sshModeFile}" 2>/dev/null || echo normal)"
if [ "$mode" = "offline-on-reprobe" ] && [ "$n" -ge 2 ]; then
  exit 255
fi
if [ -d "${remoteStagedApp}" ]; then
  echo "${remoteStagedApp}"
  plutil -extract T3ForkCommit raw "${remoteStagedApp}/Contents/Info.plist"
else
  echo "${remoteInstalledApp}"
  plutil -extract T3ForkCommit raw "${remoteInstalledApp}/Contents/Info.plist"
fi
`,
    );
    writeExecutable(
      NodePath.join(fixture.binDir, "rsync"),
      `#!/usr/bin/env bash
set -euo pipefail
n=$(($(cat "${rsyncCountFile}" 2>/dev/null || echo 0) + 1))
echo "$n" >"${rsyncCountFile}"
src=""
dst=""
for arg in "$@"; do
  src="$dst"
  dst="$arg"
done
echo "$n:$*" >> "${rsyncLog}"
mode="$(cat "${rsyncModeFile}" 2>/dev/null || echo succeed)"
if [ "$mode" = "drop-then-succeed" ] && [ "$n" -eq 1 ]; then
  # Simulate partial transfer and the build host moving staged -> installed during sleep.
  echo "partial" > "\${dst%/}/partial-marker"
  rm -rf "${remoteStagedApp}"
  exit 255
fi
if [ "$mode" = "always-drop" ]; then
  exit 16
fi
remote_quoted="\${src#mac-mini:}"
eval "remote_path=$remote_quoted"
cp -R "\${remote_path%/}/." "\${dst%/}/"
`,
    );
    writeExecutable(NodePath.join(fixture.binDir, "codesign"), "#!/usr/bin/env bash\nexit 0\n");

    const env = {
      HOME: localHome,
      FORK_STATE_DIR: localStateDir,
      FORK_APP_PATH: sharedAppPath,
      FORK_BUILD_HOST: "mac-mini",
      FORK_FETCH_RETRY_DELAY_SECONDS: "0",
    };

    // 1. Mid-copy SSH drop (exit 255) re-probes after staged moved to installed, keeps partial incoming, and succeeds.
    NodeFS.writeFileSync(rsyncModeFile, "drop-then-succeed\n");
    const retryOk = runForkScript(fixture, "scripts/fork/fetch-app.sh", [], env);
    expect(retryOk.exitCode).toBe(0);
    expect(retryOk.output).toContain("copy from mac-mini interrupted (exit 255); retrying once");
    expect(retryOk.output).toContain("fetch: staged");
    const retryCalls = readLines(rsyncLog);
    expect(retryCalls).toHaveLength(2);
    expect(retryCalls[0]).toContain("ServerAliveInterval=15");
    expect(retryCalls[0]).toContain("ServerAliveCountMax=2");
    expect(retryCalls[0]).toContain("/staged/");
    expect(retryCalls[1]).toContain("/Applications/");
    expect(
      NodeFS.existsSync(NodePath.join(localStateDir, "staged/T3 Code (Fork).app/partial-marker")),
    ).toBe(true);

    // 2. Copy drop followed by unreachable build host on re-probe (255) cleans up incoming and exits 0.
    NodeFS.rmSync(NodePath.join(localStateDir, "staged"), { recursive: true, force: true });
    NodeFS.rmSync(rsyncLog, { force: true });
    NodeFS.writeFileSync(rsyncCountFile, "0\n");
    NodeFS.writeFileSync(sshCountFile, "0\n");
    NodeFS.writeFileSync(sshModeFile, "offline-on-reprobe\n");
    NodeFS.writeFileSync(rsyncModeFile, "always-drop\n");
    const offlineAfterDrop = runForkScript(fixture, "scripts/fork/fetch-app.sh", [], env);
    expect(offlineAfterDrop.exitCode).toBe(0);
    expect(readLines(rsyncLog)).toHaveLength(1);
    expect(NodeFS.existsSync(NodePath.join(localStateDir, "incoming/T3 Code (Fork).app"))).toBe(
      false,
    );

    // 3. Persistent copy failure retries once, cleans up incoming, and fails with exit 1.
    NodeFS.rmSync(rsyncLog, { force: true });
    NodeFS.writeFileSync(rsyncCountFile, "0\n");
    NodeFS.writeFileSync(sshCountFile, "0\n");
    NodeFS.writeFileSync(sshModeFile, "normal\n");
    NodeFS.writeFileSync(rsyncModeFile, "always-drop\n");
    const persistentDrop = runForkScript(fixture, "scripts/fork/fetch-app.sh", [], env);
    expect(persistentDrop.exitCode).toBe(1);
    expect(persistentDrop.output).toContain("fetch: the copy from mac-mini failed");
    expect(readLines(rsyncLog)).toHaveLength(2);
    expect(NodeFS.existsSync(NodePath.join(localStateDir, "incoming/T3 Code (Fork).app"))).toBe(
      false,
    );
  });

  it("restores only build-generated files modified during build-app.sh while preserving unrelated edits", () => {
    const fixture = createFixture();
    const runGit = (...args: string[]) =>
      NodeChildProcess.execFileSync("git", args, { cwd: fixture.repo, encoding: "utf8" }).trim();
    writeExecutable(
      NodePath.join(fixture.repo, "scripts/fork/build-app.sh"),
      NodeFS.readFileSync(BUILD_APP_SH, "utf8"),
    );
    runGit("add", "scripts/fork/build-app.sh");
    runGit(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "use real build-app.sh",
    );

    const generatedRel = "apps/desktop/src/preview/AnnotationStyles.generated.ts";
    const generatedAbs = NodePath.join(fixture.repo, generatedRel);
    const originalContent = "// Generated\nexport const previewAnnotationStyles = 'orig';\n";
    commitChange(fixture.repo, generatedRel, originalContent);

    const unrelatedRel = "apps/desktop/src/unrelated.ts";
    const unrelatedAbs = NodePath.join(fixture.repo, unrelatedRel);
    commitChange(fixture.repo, unrelatedRel, "export const v = 1;\n");
    runGit("tag", "v0.1.16-nightly.20261208.5927");

    const nodeModeFile = NodePath.join(fixture.root, "node-mode");
    writeExecutable(
      NodePath.join(fixture.binDir, "security"),
      `#!/usr/bin/env bash
echo '  1) DEADBEEF "T3 Code Fork Signing"'
`,
    );
    writeExecutable(NodePath.join(fixture.binDir, "vp"), "#!/usr/bin/env bash\nexit 0\n");
    writeExecutable(NodePath.join(fixture.binDir, "sips"), "#!/usr/bin/env bash\nexit 0\n");
    writeExecutable(NodePath.join(fixture.binDir, "iconutil"), "#!/usr/bin/env bash\nexit 0\n");
    writeExecutable(NodePath.join(fixture.binDir, "codesign"), "#!/usr/bin/env bash\nexit 0\n");
    writeExecutable(
      NodePath.join(fixture.binDir, "node"),
      `#!/usr/bin/env bash
set -euo pipefail
out=""
while [ $# -gt 0 ]; do
  if [ "$1" = "--output-dir" ]; then
    out="$2"
    shift 2
  else
    shift
  fi
done
printf "// Generated\\nexport const previewAnnotationStyles = 'dirty';\\n" > "${generatedAbs}"
mode="$(cat "${nodeModeFile}" 2>/dev/null || echo succeed)"
if [ "$mode" = "succeed-with-concurrent-edit" ]; then
  printf "export const v = 2;\\n" > "${unrelatedAbs}"
fi
if [ "$mode" = "fail" ]; then
  exit 1
fi
app="$out/mac-arm64/T3 Code.app"
mkdir -p "$app/Contents/Resources"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>com.t3tools.t3code</string>
  <key>CFBundleDisplayName</key>
  <string>T3 Code</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.16-nightly.20261208.5927</string>
  <key>CFBundleURLTypes</key>
  <array/>
  <key>CFBundleDocumentTypes</key>
  <array/>
</dict>
</plist>
PLIST
`,
    );

    const env = {
      FORK_STATE_DIR: fixture.stateDir,
      FORK_SIGN_IDENTITY: "T3 Code Fork Signing",
    };

    // 1. Pre-existing uncommitted edits cause exit 2 and are NOT reverted.
    NodeFS.writeFileSync(generatedAbs, "// user edit\n");
    const dirtyBefore = runForkScript(fixture, "scripts/fork/build-app.sh", [], env);
    expect(dirtyBefore.exitCode).toBe(2);
    expect(NodeFS.readFileSync(generatedAbs, "utf8")).toBe("// user edit\n");
    runGit("checkout", "--", generatedRel);

    // 2. Clean build restores the generated file while preserving an unrelated edit saved mid-build.
    NodeFS.writeFileSync(nodeModeFile, "succeed-with-concurrent-edit\n");
    const okRun = runForkScript(fixture, "scripts/fork/build-app.sh", [], env);
    expect(okRun.exitCode).toBe(0);
    expect(okRun.output).toContain(
      `restoring generated files modified during build: ${generatedRel}`,
    );
    expect(okRun.output).toContain("build: staged");
    expect(NodeFS.readFileSync(generatedAbs, "utf8")).toBe(originalContent);
    expect(runGit("status", "--porcelain", "--", generatedRel)).toBe("");
    expect(NodeFS.readFileSync(unrelatedAbs, "utf8")).toBe("export const v = 2;\n");
    runGit("checkout", "--", unrelatedRel);

    // 3. Failed build that dirtied a generated file still exits non-zero and restores it.
    NodeFS.writeFileSync(nodeModeFile, "fail\n");
    const failRun = runForkScript(fixture, "scripts/fork/build-app.sh", [], env);
    expect(failRun.exitCode).toBe(1);
    expect(failRun.output).toContain(
      `restoring generated files modified during build: ${generatedRel}`,
    );
    expect(NodeFS.readFileSync(generatedAbs, "utf8")).toBe(originalContent);
    expect(runGit("status", "--porcelain", "--", generatedRel)).toBe("");
  });

  it("coordinates loaded profile LaunchAgents during update.sh and manual-update.sh", () => {
    const fixture = createFixture({ realUpdateScript: true });
    writeExecutable(
      NodePath.join(fixture.repo, "scripts/fork/manual-update.sh"),
      NodeFS.readFileSync(MANUAL_UPDATE_SH, "utf8"),
    );
    writeExecutable(
      NodePath.join(fixture.repo, "scripts/fork/install-applet.sh"),
      "#!/usr/bin/env bash\nexit 0\n",
    );

    const appPath = NodePath.join(fixture.root, "installed/T3 Code (Fork).app");
    const stagedPath = NodePath.join(fixture.stateDir, "staged/T3 Code (Fork).app");
    const exe = `${appPath}/Contents/MacOS/T3 Code (Nightly)`;
    const mainHome = NodePath.join(fixture.root, "home-main");
    const profileHome = NodePath.join(fixture.root, "home-sina");
    const agentsDir = NodePath.join(fixture.root, "launch-agents");
    const profileLabel = "com.kliebhan.t3code-profile-sina";
    const profilePlist = NodePath.join(agentsDir, `${profileLabel}.plist`);
    const launchctlState = NodePath.join(fixture.root, "profile-loaded");
    const launchctlLog = NodePath.join(fixture.root, "launchctl.log");
    const relaunchLog = NodePath.join(fixture.root, "relaunch.log");
    const mainActiveFile = NodePath.join(fixture.root, "main-active");
    const profileActiveFile = NodePath.join(fixture.root, "profile-active");

    NodeFS.mkdirSync(agentsDir, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(mainHome, "userdata"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(profileHome, "userdata"), { recursive: true });
    NodeFS.writeFileSync(launchctlState, "1\n");
    NodeFS.writeFileSync(mainActiveFile, "0\n");
    NodeFS.writeFileSync(profileActiveFile, "1\n");
    NodeFS.writeFileSync(
      profilePlist,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${profileLabel}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${exe}</string>
    <string>serve</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>T3CODE_HOME</key>
    <string>${profileHome}</string>
  </dict>
</dict>
</plist>
`,
    );

    writeFakeMacAppBundle(
      appPath,
      "1111111111111111111111111111111111111111",
      "0.1.17-nightly.20261216.1",
    );
    writeFakeMacAppBundle(
      stagedPath,
      "2222222222222222222222222222222222222222",
      "0.1.17-nightly.20261217.2",
    );

    writeExecutable(
      NodePath.join(fixture.binDir, "sqlite3"),
      `#!/usr/bin/env bash
case "$1" in
  *"${mainHome}"*) cat "${mainActiveFile}" ;;
  *"${profileHome}"*) cat "${profileActiveFile}" ;;
  *) echo "0" ;;
esac
`,
    );
    writeExecutable(
      NodePath.join(fixture.binDir, "env"),
      `#!/usr/bin/env bash
if [[ " $* " == *" open -g -a "* ]]; then
  echo "$*" >> "${relaunchLog}"
  exit 0
fi
exec /usr/bin/env "$@"
`,
    );
    writeExecutable(
      NodePath.join(fixture.binDir, "launchctl"),
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${launchctlLog}"
case "$1" in
  print)
    [ -f "${launchctlState}" ] && exit 0
    exit 1
    ;;
  bootout)
    rm -f "${launchctlState}"
    exit 0
    ;;
  bootstrap)
    echo 1 > "${launchctlState}"
    exit 0
    ;;
esac
exit 0
`,
    );

    const appPid = NodeChildProcess.execFileSync(
      "/bin/sh",
      ["-c", "/bin/sleep 60 </dev/null >/dev/null 2>&1 & echo $!"],
      { encoding: "utf8" },
    ).trim();
    try {
      writeExecutable(
        NodePath.join(fixture.binDir, "ps"),
        `#!/usr/bin/env bash
if [ "$1" = "-axo" ] && [ "$2" = "comm=" ]; then
  if kill -0 ${appPid} 2>/dev/null; then
    printf '%s\\n' "${exe}"
  fi
  if [ -f "${launchctlState}" ]; then
    printf '%s\\n' "${exe}"
  fi
  exit 0
fi
if [ "$1" = "-axo" ] && [ "$2" = "pid=,ppid=,comm=" ]; then
  if kill -0 ${appPid} 2>/dev/null; then
    printf '%s 1 %s\\n' "${appPid}" "${exe}"
  fi
  if [ -f "${launchctlState}" ]; then
    printf '888888 1 %s\\n' "${exe}"
  fi
  exit 0
fi
if [ "$1" = "eww" ] && [ "$2" = "-o" ] && [ "$3" = "command=" ] && [ "$4" = "-p" ]; then
  case "$5" in
    ${appPid}) printf '%s T3CODE_HOME=%s USER=fabi\\n' "${exe}" "${mainHome}" ;;
    888888) printf '%s serve ELECTRON_RUN_AS_NODE=1 T3CODE_HOME=%s\\n' "${exe}" "${profileHome}" ;;
  esac
  exit 0
fi
exec /bin/ps "$@"
`,
      );

      // 1. Active run in profile blocks scheduled nightly restart even when main app is idle.
      const blocked = runForkScript(fixture, "scripts/fork/update.sh", ["--install-only"], {
        FORK_RESTART_FROM_HOUR: "0",
        FORK_RESTART_BEFORE_HOUR: "24",
      });
      expect(blocked.exitCode).toBe(0);
      expect(NodeFS.existsSync(stagedPath)).toBe(true);
      expect(NodeFS.existsSync(launchctlState)).toBe(true);

      // 2. manual-update.sh sums active runs from main app (2) + profile (1) = 3.
      NodeFS.writeFileSync(mainActiveFile, "2\n");
      const manualWait = runForkScript(fixture, "scripts/fork/manual-update.sh", [], {
        MANUAL_RUN_ID: "profile-wait",
        FORK_RESTART_FROM_HOUR: "25",
        FORK_RESTART_BEFORE_HOUR: "25",
      });
      expect(manualWait.exitCode).toBe(0);
      expect(manualWait.output).toContain("status=waiting");
      expect(manualWait.output).toContain("runs=3");

      // 3. When idle during restart window, update.sh stops both GUI app and profile, swaps, and restarts both.
      NodeFS.writeFileSync(mainActiveFile, "0\n");
      NodeFS.writeFileSync(profileActiveFile, "0\n");
      const installedBoth = runForkScript(fixture, "scripts/fork/update.sh", ["--install-only"], {
        FORK_RESTART_FROM_HOUR: "0",
        FORK_RESTART_BEFORE_HOUR: "24",
      });
      expect(installedBoth.exitCode).toBe(0);
      expect(NodeFS.existsSync(stagedPath)).toBe(false);
      expect(NodeFS.existsSync(launchctlState)).toBe(true);
      expect(readLines(relaunchLog)).toHaveLength(1);
      expect(readLines(launchctlLog).some((line) => line.startsWith("bootout "))).toBe(true);
      expect(readLines(launchctlLog).some((line) => line.startsWith("bootstrap "))).toBe(true);

      // 4. With GUI app closed and only the profile agent running, --install-only --restart updates and restarts it.
      writeFakeMacAppBundle(
        stagedPath,
        "3333333333333333333333333333333333333333",
        "0.1.17-nightly.20261218.3",
      );
      const profileOnly = runForkScript(fixture, "scripts/fork/update.sh", [
        "--install-only",
        "--restart",
      ]);
      expect(profileOnly.exitCode).toBe(0);
      expect(profileOnly.output).toContain("update: restarting 1 profile agent(s) for the update");
      expect(NodeFS.existsSync(stagedPath)).toBe(false);
      expect(NodeFS.existsSync(launchctlState)).toBe(true);

      // 5. Under macOS /bin/bash (3.2) with set -u and zero loaded profile agents, empty arrays must not fail.
      NodeFS.rmSync(launchctlState, { force: true });
      writeFakeMacAppBundle(
        stagedPath,
        "4444444444444444444444444444444444444444",
        "0.1.17-nightly.20261219.4",
      );
      const bash32Output = NodeChildProcess.execFileSync(
        "/bin/bash",
        ["scripts/fork/update.sh", "--install-only"],
        {
          cwd: fixture.repo,
          env: {
            ...process.env,
            FORK_UPDATE_LOCKED: "",
            FORK_IOS_UPDATE_LOCKED: "",
            FORK_IOS_BUILD_LOCKED: "",
            FORK_SYNC_LOCKED: "",
            PATH: `${fixture.binDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
            VP_ENV: NodePath.join(fixture.root, "vp-env.sh"),
            FORK_STATE_DIR: fixture.stateDir,
            FORK_APP_PATH: appPath,
            FORK_BUILD_HOST: "",
            FORK_PI_NPM_DIR: NodePath.join(fixture.root, "pi-npm"),
            FORK_PROFILE_AGENTS_DIR: agentsDir,
          },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      expect(bash32Output).toContain("update: installed 0.1.17-nightly.20261219.4");
      expect(NodeFS.existsSync(stagedPath)).toBe(false);
    } finally {
      try {
        process.kill(Number(appPid), "SIGKILL");
      } catch {
        // already exited on SIGTERM
      }
    }
  });
});
