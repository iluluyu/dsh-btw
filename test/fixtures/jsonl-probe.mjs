import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

export function installJsonlProbeFixture(packageFixture) {
	const cordis = pathToFileURL(createRequire(import.meta.url).resolve("@deepseek-ai/cordis")).href;
	packageFixture("cordis", `export { Context } from ${JSON.stringify(cordis)};`);
	packageFixture("dsh-session", "export const SESSION_FORMAT_VERSION = 4;");
	return packageFixture("dsh-session-persistence-jsonl", String.raw`
	import { dirname, join } from "node:path";
	import { mkdir, stat, writeFile } from "node:fs/promises";
	let changedLayout = false;
	export function setChangedLayout(value) { changedLayout = value; }
	export function apply(ctx, { root }) {
		const entries = new Map();
		ctx.provide("sessionPersistence", {
			async create(header) {
				if (header.cwd !== undefined && !(await stat(header.cwd)).isDirectory()) throw new Error("workspace must be a directory");
				const project = header.cwd === undefined ? "_no-cwd" : "--" + header.cwd
					.replace(/[\\/:]+/g, "-").replace(/^-+/, "")
					.replace(/[^A-Za-z0-9._-]/g, ch => "~" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")) + "--";
				return { async flush() {
					const path = join(root, changedLayout ? "changed-layout" : project, header.id, "session.v4.jsonl");
					await mkdir(dirname(path), { recursive: true });
					await writeFile(path, "synthetic session header");
					entries.set(header.id, { header, location: { kind: "jsonl", path } });
				}, async close() {} };
			},
			async stat(id) { return entries.get(id); },
		});
	}
`);
}
