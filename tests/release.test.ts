/**
 * Validates scripts/release.mjs CLI argument checks, pack directory guard, and inventory validation.
 *
 * @module-tag windows
 * @module-tag macos
 */
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { repoRoot } from "./helpers.ts";

const releaseScript = join(repoRoot, "scripts", "release.mjs");
const work = mkdtempSync(join(tmpdir(), "inspex-release-test-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function runRelease(
	args: string[],
	options: { script?: string; env?: NodeJS.ProcessEnv } = {},
): { status: number | null; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [options.script ?? releaseScript, ...args], {
		cwd: repoRoot,
		encoding: "utf8",
		...(options.env ? { env: options.env } : {}),
	});
	if (result.error) throw result.error;
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

let seq = 0;
function makeDir(): string {
	const dir = join(work, `case-${++seq}`);
	mkdirSync(dir, { recursive: true });
	return dir;
}

describe("scripts/release.mjs", () => {
	it.each([
		["no flags", []],
		["both --pack-dir and --publish-dir", ["--pack-dir", "a", "--publish-dir", "b"]],
		["--pack-dir with --dry-run", ["--pack-dir", "a", "--dry-run"]],
	])("rejects invalid CLI arguments (%s)", (_label, args) => {
		const res = runRelease(args);
		expect(res.status).not.toBe(0);
		expect(res.stderr).toContain("Choose --pack-dir <empty directory> or --publish-dir");
	});

	it("runs when started through a symbolic link", ({ skip }) => {
		const script = join(makeDir(), "release.mjs");
		try {
			symlinkSync(releaseScript, script, "file");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EPERM") skip();
			throw error;
		}
		const res = runRelease([], { script });
		expect(res.status).not.toBe(0);
		expect(res.stderr).toContain("Choose --pack-dir <empty directory> or --publish-dir");
	});

	it("packs into a directory whose name a shell would split", () => {
		const dir = join(makeDir(), "R&D pack");
		const res = runRelease(["--pack-dir", dir]);
		expect(res).toMatchObject({ status: 0, stderr: "" });
		expect(existsSync(join(dir, "package.tgz"))).toBe(true);
	});

	it("does not take an interrupted registry lookup for an answer", ({ skip }) => {
		if (process.platform === "win32") skip();
		const dir = makeDir();
		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({ name: "inspex", version: "1.0.0", file: "package.tgz" }),
		);
		writeFileSync(join(dir, "package.tgz"), "tarball");
		// An `npm` that reports the version as unpublished, then is killed before it exits.
		const bin = makeDir();
		writeFileSync(join(bin, "npm"), `#!/bin/sh\necho '{"error":{"code":"E404"}}'\nkill -TERM $$\n`);
		chmodSync(join(bin, "npm"), 0o755);
		const res = runRelease(["--publish-dir", dir, "--dry-run"], {
			env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
		});
		expect(res.status).not.toBe(0);
		expect(res.stdout).not.toContain("would be published");
		expect(res.stderr).toContain("signal SIGTERM");
	});

	it("refuses to pack into a non-empty directory", () => {
		const dir = makeDir();
		writeFileSync(join(dir, "existing.txt"), "x");
		const res = runRelease(["--pack-dir", dir]);
		expect(res.status).not.toBe(0);
		expect(res.stderr).toContain("Pack directory must be empty");
	});

	it.each([
		["invalid package name", { name: "../bad", version: "1.0.0", file: "package.tgz" }],
		["prerelease version", { name: "inspex", version: "1.0.0-beta.1", file: "package.tgz" }],
		["wrong tarball name", { name: "inspex", version: "1.0.0", file: "other.tgz" }],
		["null inventory", null],
	])("rejects invalid release inventory (%s)", (_label, inventory) => {
		const dir = makeDir();
		writeFileSync(join(dir, "package.json"), JSON.stringify(inventory));
		writeFileSync(join(dir, "package.tgz"), "tarball");
		const res = runRelease(["--publish-dir", dir, "--dry-run"]);
		expect(res.status).not.toBe(0);
		expect(res.stderr).toContain("Invalid release inventory");
	});

	it("rejects a tarball that is a symlink", ({ skip }) => {
		const dir = makeDir();
		const target = join(work, "target.tgz");
		writeFileSync(target, "tarball");
		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({ name: "inspex", version: "1.0.0", file: "package.tgz" }),
		);
		try {
			symlinkSync(target, join(dir, "package.tgz"), "file");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EPERM") skip();
			throw error;
		}
		const res = runRelease(["--publish-dir", dir, "--dry-run"]);
		expect(res.status).not.toBe(0);
		expect(res.stderr).toContain("Release artifact must be a regular file");
	});
});
