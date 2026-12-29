// PromptFiles on a sessions server with real machine access, place folders and files in the case's own home and project.

import assert from "node:assert/strict";
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	appendedPath,
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	isChordError,
	type PiRoamPrincipal,
	parentPath,
	type Reference,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import { Machine, type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
	AgentsFilesList,
	applied,
	HOME_FOLDER,
	offered,
	PromptFiles,
	type PromptSkillFile,
	SkillsList,
	TemplatesList,
} from "@earendil-works/pi-roam/v1/prompt";
import { NodeExecutionEnv, OneThing } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import { builtInPlugin, ids, type PagePerson, pluginFacet, refused, within } from "@earendil-works/pi-roam/v1/testing";
import { type SessionsServer, sessionsServer, withMachines } from "../../../test/sessions-server.ts";
import { BY } from "../../../test/things/kind-server.ts";
import { newFile } from "../new-prompt-file.ts";
import { foundSkills } from "../skills-found.ts";
import { foundTemplates } from "../templates-found.ts";

let s: SessionsServer;
let work: FolderPath;
let machine: MachineId;
let session: SessionId;
let editor: PagePerson;

const promptServer = () => pluginFacet(builtInPlugin("prompt"), "server", context);

beforeEach(async () => {
	s = await sessionsServer(context, [...(await withMachines(context)), await promptServer()]);
	const one = await s.n.host.get(OneThing, { kind: ThisDevice.name }, context);
	machine = ids.thing(await until(one.thing, (id) => id !== "", within("This device", context)), Machine);
	one.release();
	work = await s.folder("repo/app");
	await s.folder("repo/.git");
	session = await s.session("Work", { location: { kind: "folder", location: { machine, folder: work } } });
	editor = await s.n.person("Ann", session);
});

afterEach(async () => {
	await s.close();
	assert.deepEqual(s.n.world.errors, []);
});

/** Holds the public contract as a real caller, with the reference released by the root. */
function usingFiles<T>(
	run: (files: Reference<typeof PromptFiles>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
	principal: PiRoamPrincipal = editor,
	folder: string = work,
): Promise<T> {
	return s.n.host.root(
		async (ctx) => run(await ctx.get(PromptFiles, { workspace: session, machine, folder }), ctx),
		context,
		{ principal },
	);
}

const SKILL = "---\ndescription: A skill\n---\n\nRun it.\n";
const NEW_SKILL = { source: "project", slug: "daily", name: "Daily", description: "Plan", body: "  Today  " } as const;
const NEW_TEMPLATE = { source: "project", name: "todo_list", description: "To do", body: "  List $1  " } as const;

const below = (dir: string, name: string) => appendedPath(dir, name)!;
const where = () => ({ env: new NodeExecutionEnv({ cwd: work }), home: s.home, folder: work });

async function put(name: string, text = SKILL, dir: string = work): Promise<string> {
	const path = below(dir, name);
	await mkdir(parentPath(path)!, { recursive: true });
	await writeFile(path, text);
	return path;
}

describe("inspecting discovered prompt files", () => {
	it("lists the document first, classifies scripts and references and skips dependencies, hidden files and escaping links", async () => {
		const skillPath = await put(".pi/skills/build/SKILL.md");
		const dir = parentPath(skillPath)!;
		const script = await put("scripts/run.py", "print(1)", dir);
		await put("scripts/nested/start", "x", dir);
		await put("templates/in.md", "in", dir);
		await put("bin/index.ts", "go", dir);
		await put("build.sh", "run", dir);
		await put(".hidden.py", "", dir);
		await symlink(".hidden-link", below(dir, ".hidden-link"));
		await put(".git/config", "", dir);
		await put("scripts/node_modules/a.js", "", dir);
		const secret = await put("private", "secret");
		const link = below(dir, "scripts/escape");
		await symlink(secret, link);
		await symlink(work, below(dir, "outside"), "dir");
		await symlink(dir, below(dir, "templates/loop"), "dir");
		const expected: PromptSkillFile[] = [
			{ relativePath: "SKILL.md", fullPath: skillPath, kind: "doc", size: Buffer.byteLength(SKILL) },
			{
				relativePath: "bin/index.ts",
				fullPath: below(dir, "bin/index.ts"),
				kind: "script",
				runtime: "node",
				size: 2,
			},
			{ relativePath: "build.sh", fullPath: below(dir, "build.sh"), kind: "script", runtime: "bash", size: 3 },
			{
				relativePath: "scripts/nested/start",
				fullPath: below(dir, "scripts/nested/start"),
				kind: "script",
				size: 1,
			},
			{ relativePath: "scripts/run.py", fullPath: script, kind: "script", runtime: "python3", size: 8 },
			{ relativePath: "templates/in.md", fullPath: below(dir, "templates/in.md"), kind: "reference", size: 2 },
		];
		await usingFiles(async (files, ctx) => {
			assert.equal(files.canWrite.value, true);
			assert.deepEqual(await files.listSkillFiles({ skillPath }, ctx), { rootDir: dir, files: expected });
			assert.equal((await files.readFile({ path: script }, ctx)).content, "print(1)");
			await refused(files.readFile({ path: below(dir, "scripts") }, ctx));
			await refused(files.readFile({ path: below(dir, ".hidden.py") }, ctx));
			await refused(files.readFile({ path: link }, ctx));
			await refused(files.readFile({ path: below(dir, "outside/private") }, ctx));
			await refused(files.listSkillFiles({ skillPath: secret }, ctx));
			await refused(files.listSkillFiles({ skillPath: script }, ctx));
		});
	});

	it("reports scripts only when present and never treats nested documents as separate skills", async () => {
		await put(".pi/skills/a/SKILL.md");
		await put(".pi/skills/a/scripts/run.py", "");
		await put(".pi/skills/b/SKILL.md");
		await put(".pi/skills/b/.tool/run.py", "");
		await put(".pi/skills/b/node_modules/a.js", "");
		await put(".pi/skills/c/skill.md");
		await put(".pi/skills/c/tools/run.rb", "");
		const nested = await put(".pi/skills/c/tools/SKILL.md");
		const { skills } = await foundSkills(where(), context);
		assert.deepEqual(
			skills.map(({ name, hasScripts }) => [name, hasScripts]),
			[
				["a", true],
				["b", undefined],
				["c", true],
			],
		);
		assert.equal(Object.hasOwn(skills[1]!, "hasScripts"), false);
		await usingFiles(async (files, ctx) => {
			await refused(files.listSkillFiles({ skillPath: nested }, ctx));
			await refused(files.deleteSkill({ path: nested }, ctx));
		});
	});

	it("lists a loose file alone and removes only that file", async () => {
		const path = await put(".pi/skills/one.md");
		const other = await put(".pi/skills/notes.md", "Not a skill");
		await usingFiles(async (files, ctx) => {
			assert.deepEqual(await files.listSkillFiles({ skillPath: path }, ctx), {
				rootDir: parentPath(path),
				files: [{ relativePath: "one.md", fullPath: path, kind: "doc", size: Buffer.byteLength(SKILL) }],
			});
			assert.equal((await files.readFile({ path }, ctx)).content, SKILL);
			await refused(files.readFile({ path: other }, ctx));
			assert.equal(await files.deleteSkill({ path }, ctx), null);
			assert.deepEqual(await readdir(parentPath(path)!), ["notes.md"]);
		});
	});

	it("keeps the document and first 199 relative paths even when every name sorts before the document", async () => {
		const skillPath = await put(".pi/skills/many/SKILL.md");
		const dir = parentPath(skillPath)!;
		const names = Array.from({ length: 201 }, (_, i) => String(i).padStart(3, "0"));
		await Promise.all(names.map((name) => writeFile(below(dir, name), "")));
		await usingFiles(async (files, ctx) => {
			const result = await files.listSkillFiles({ skillPath }, ctx);
			assert.deepEqual(
				result.files.map((file) => file.relativePath),
				["SKILL.md", ...names.slice(0, 199)],
			);
		});
	});

	it("reads only the active instructions file, templates and discovered skills at this location", async () => {
		const agents = await put("AGENTS.md", "Instructions");
		const shadowed = await put("CLAUDE.md", "Shadowed");
		const template = await put(".pi/prompts/todo.md", "TODO");
		const skill = await put(".pi/skills/build/SKILL.md");
		const bare = await put(".pi/skills/bare/SKILL.md", "No description");
		const nested = await put(".pi/prompts/nested/todo.md");
		const outside = await put("readme.md");
		const traversal = [parentPath(skill)!, "..", "build", "SKILL.md"].join("/");
		await usingFiles(async (files, ctx) => {
			for (const [path, content] of [
				[agents, "Instructions"],
				[template, "TODO"],
				[skill, SKILL],
			] as const) {
				assert.deepEqual(await files.readFile({ path }, ctx), {
					path,
					content,
					truncated: false,
					size: Buffer.byteLength(content),
				});
			}
			for (const path of [shadowed, bare, nested, outside, traversal, "/etc/passwd"]) {
				await refused(files.readFile({ path }, ctx));
			}
			await refused(files.listSkillFiles({ skillPath: bare }, ctx));
			await refused(files.deleteTemplate({ path: nested }, ctx));
		});
	});

	it("truncates at 128 KiB without splitting a UTF-8 character and reports the original byte size", async () => {
		const prefix = "a".repeat(131071);
		const path = await put("AGENTS.md", `${prefix}界`);
		await usingFiles(async (files, ctx) => {
			assert.deepEqual(await files.readFile({ path }, ctx), {
				path,
				content: prefix,
				truncated: true,
				size: 131074,
			});
			await writeFile(path, `${prefix}b`);
			assert.deepEqual(await files.readFile({ path }, ctx), {
				path,
				content: `${prefix}b`,
				truncated: false,
				size: 131072,
			});
		});
	});
});

describe("creating and deleting prompt files", () => {
	const description = 'Plan: "day" #1\n---\ndisable-model-invocation: true';

	it("returns the same files through all three public lists and keeps the file reference live across reload", async () => {
		const agents = await put("AGENTS.md", "Instructions");
		await usingFiles(async (files, ctx) => {
			const { path, dir } = await files.createSkill(NEW_SKILL, ctx);
			await put("scripts/run.py", "pass", dir);
			const template = await files.createTemplate(NEW_TEMPLATE, ctx);
			const params = { workspace: session, machine, folder: work };
			const skills = await ctx.get(SkillsList, params);
			const templates = await ctx.get(TemplatesList, params);
			const instructions = await ctx.get(AgentsFilesList, params);
			const found = await until(skills.looked, ({ kind }) => kind !== "reading", within("skills", ctx));
			const prompts = await until(templates.looked, ({ kind }) => kind !== "reading", within("templates", ctx));
			const docs = await until(instructions.looked, ({ kind }) => kind !== "reading", within("instructions", ctx));
			assert.ok(found.kind === "found" && prompts.kind === "found" && docs.kind === "found");
			assert.deepEqual(offered(found.skills, { user: false, project: true }).offered, [
				{
					name: "Daily",
					description: "Plan",
					path,
					source: "project",
					disableModelInvocation: false,
					hasScripts: true,
				},
			]);
			assert.deepEqual(prompts.templates, [
				{ name: "todo_list", description: "To do", path: template.path, source: "project" },
			]);
			assert.ok(
				applied(docs.files, { serverGlobal: false, machineGlobal: false, workingFolder: true }).includes(agents),
			);
			await s.n.world.reload((await promptServer()).name, ctx);
			assert.equal((await files.listSkillFiles({ skillPath: path }, ctx)).files.length, 2);
			assert.equal((await files.readFile(template, ctx)).path, template.path);
		});
	});

	for (const source of ["user", "project"] as const) {
		it(`creates a discoverable ${source} skill with quoted YAML and deletes its whole directory`, async () => {
			const name = 'A "name" \\ #2';
			const input = { ...NEW_SKILL, source, name, description };
			const root = source === "user" ? below(s.home, ".config/hooty/skills") : below(work, ".pi/skills");
			await usingFiles(async (files, ctx) => {
				const { path, dir } = await files.createSkill(input, ctx);
				assert.equal(dir, below(root, "daily"));
				assert.equal(path, below(dir, "SKILL.md"));
				await refused(files.createSkill({ ...input, body: "Don't replace" }, ctx), "invalid");
				assert.equal(
					await readFile(path, "utf8"),
					`---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n\nToday\n`,
				);
				assert.deepEqual((await foundSkills(where(), context)).skills, [
					{ name, description, source, path, disableModelInvocation: false },
				]);
				await put("scripts/run.py", "print(1)", dir);
				assert.equal(await files.deleteSkill({ path }, ctx), null);
				assert.deepEqual(await readdir(root), []);
				await refused(files.deleteSkill({ path }, ctx));
			});
		});

		it(`creates a discoverable ${source} template with an argument hint and deletes just its file`, async () => {
			const argumentHint = '"topic": #1\nnext';
			const input = { ...NEW_TEMPLATE, source, description, argumentHint };
			const root = source === "user" ? below(s.home, ".config/hooty/prompts") : below(work, ".pi/prompts");
			await usingFiles(async (files, ctx) => {
				const { path } = await files.createTemplate(input, ctx);
				assert.equal(path, below(root, "todo_list.md"));
				await refused(files.createTemplate({ ...input, body: "Don't replace" }, ctx), "invalid");
				assert.equal(
					await readFile(path, "utf8"),
					`---\ndescription: ${JSON.stringify(description)}\nargument-hint: ${JSON.stringify(argumentHint)}\n---\n\nList $1\n`,
				);
				assert.deepEqual((await foundTemplates(where(), context)).templates, [
					{ name: input.name, description, argumentHint, source, path },
				]);
				assert.equal(await files.deleteTemplate({ path }, ctx), null);
				assert.deepEqual(await readdir(root), []);
				await refused(files.deleteTemplate({ path }, ctx));
			});
		});
	}

	it("refuses project creation at home, command names and a pre-existing empty skill directory", async () => {
		await usingFiles(
			async (files, ctx) => {
				await refused(files.createSkill(NEW_SKILL, ctx), "invalid");
				await refused(files.createTemplate(NEW_TEMPLATE, ctx), "invalid");
				const { path } = await files.createTemplate({ ...NEW_TEMPLATE, source: "user" }, ctx);
				assert.equal((await files.readFile({ path }, ctx)).content, '---\ndescription: "To do"\n---\n\nList $1\n');
			},
			editor,
			HOME_FOLDER,
		);
		const dir = below(work, ".pi/skills/daily");
		await mkdir(dir, { recursive: true });
		await usingFiles(async (files, ctx) => {
			await refused(files.createTemplate({ ...NEW_TEMPLATE, name: "compact" }, ctx), "invalid");
			await refused(files.createSkill(NEW_SKILL, ctx), "invalid");
			assert.deepEqual(await readdir(dir), []);
		});
	});

	it("permits only one of two concurrent creates of either name", async () => {
		await usingFiles(async (files, ctx) => {
			for (const make of [() => files.createSkill(NEW_SKILL, ctx), () => files.createTemplate(NEW_TEMPLATE, ctx)]) {
				const results = await Promise.allSettled([make(), make()]);
				assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
				const failed = results.find((result) => result.status === "rejected");
				assert.ok(isChordError(failed?.reason, "invalid") && failed.reason.reason === "args");
			}
		});
	});

	it("publishes via the machine command without replacing an existing file or leaving staged files", async () => {
		const keep = (await s.n.host.registry(MachineConnections, context)).value;
		const host = await keep.reach(machine, ThisDevice.name, context);
		assert.ok(host);
		const dir = await s.folder("folder with spaces & quotes'");
		const path = below(dir, "review.md");
		const publish = (text: string) => newFile(host, ids.kind("test.box"), path, text, context);
		await publish("review");
		await refused(publish("replacement"), "invalid");
		assert.deepEqual(await readdir(dir), ["review.md"]);
		assert.equal(await readFile(path, "utf8"), "review");
	});

	it("accepts discovered .agents skills up to the git root and refuses the root itself and other files", async () => {
		const root = below(work, ".pi/skills");
		const rootDoc = await put(".pi/skills/SKILL.md");
		const outside = await put("unrelated/SKILL.md");
		const agents = await put(".agents/skills/build/SKILL.md", SKILL, parentPath(work)!);
		await usingFiles(async (files, ctx) => {
			for (const path of [root, rootDoc, outside]) await refused(files.deleteSkill({ path }, ctx));
			await refused(files.deleteTemplate({ path: outside }, ctx));
			assert.equal(await readFile(outside, "utf8"), SKILL);
			assert.equal(await readFile(rootDoc, "utf8"), SKILL);
			assert.equal(await files.deleteSkill({ path: agents }, ctx), null);
			assert.deepEqual(await readdir(parentPath(parentPath(agents)!)!), []);
		});
	});

	it("refuses links to outside skill folders, loose files, templates and instructions", async () => {
		const skill = await put("private/SKILL.md");
		const skills = below(work, ".pi/skills");
		const prompts = below(work, ".pi/prompts");
		await mkdir(skills, { recursive: true });
		await mkdir(prompts);
		await symlink(parentPath(skill)!, below(skills, "escape"), "dir");
		const loose = below(skills, "escape.md");
		const template = below(prompts, "todo_list.md");
		const agents = below(work, "AGENTS.md");
		for (const path of [loose, template, agents]) await symlink(skill, path);
		await usingFiles(async (files, ctx) => {
			for (const skillPath of [below(skills, "escape/SKILL.md"), loose]) {
				await refused(files.listSkillFiles({ skillPath }, ctx));
				await refused(files.readFile({ path: skillPath }, ctx));
				await refused(files.deleteSkill({ path: skillPath }, ctx));
			}
			await refused(files.readFile({ path: template }, ctx));
			await refused(files.readFile({ path: agents }, ctx));
			await refused(files.deleteTemplate({ path: template }, ctx));
			await refused(files.createTemplate(NEW_TEMPLATE, ctx), "invalid");
			assert.equal(await readFile(skill, "utf8"), SKILL);
		});
	});

	it("never creates or deletes through a redirected skills or prompts root", async () => {
		const dir = await s.folder("other");
		await put("old/SKILL.md", SKILL, dir);
		await put("old.md", "old", dir);
		await mkdir(below(work, ".pi"));
		for (const root of ["skills", "prompts"]) await symlink(dir, below(work, `.pi/${root}`), "dir");
		await usingFiles(async (files, ctx) => {
			await refused(files.createSkill(NEW_SKILL, ctx));
			await refused(files.createTemplate(NEW_TEMPLATE, ctx));
			await refused(files.deleteSkill({ path: below(work, ".pi/skills/old/SKILL.md") }, ctx));
			await refused(files.deleteTemplate({ path: below(work, ".pi/prompts/old.md") }, ctx));
			assert.deepEqual((await readdir(dir)).sort(), ["old", "old.md"]);
		});
	});
});

describe("prompt file admission", () => {
	it("keeps Read inside the place, rejects a different working folder and refuses all four mutations", async () => {
		const reader = await s.n.person("Ben", session);
		await s.n.role(session, session, { kind: "person", person: reader.person }, "participant");
		const path = await put(".pi/skills/build/SKILL.md");
		const script = await put(".pi/skills/build/scripts/run.py", "run");
		const template = await put(".pi/prompts/list.md", "list");
		const agents = await put("AGENTS.md", "local");
		const parent = await put("AGENTS.md", "parent", parentPath(work)!);
		const global = await put(".config/hooty/skills/other/SKILL.md", SKILL, s.home);
		const linked = below(work, ".pi/skills/build/scripts/out.py");
		await symlink(global, linked);
		await usingFiles(async (files, ctx) => {
			assert.equal(files.canWrite.value, false);
			assert.deepEqual(
				(await files.listSkillFiles({ skillPath: path }, ctx)).files.map((file) => file.fullPath),
				[path, script],
			);
			for (const local of [path, script, template, agents])
				assert.equal((await files.readFile({ path: local }, ctx)).path, local);
			for (const outside of [parent, global, linked]) await refused(files.readFile({ path: outside }, ctx));
			await refused(files.listSkillFiles({ skillPath: global }, ctx));
			await refused(files.createSkill(NEW_SKILL, ctx));
			await refused(files.createTemplate(NEW_TEMPLATE, ctx));
			await refused(files.deleteSkill({ path }, ctx));
			await refused(files.deleteTemplate({ path: template }, ctx));
		}, reader);
		await usingFiles(
			async (files, ctx) => {
				await refused(files.readFile({ path: global }, ctx));
				await refused(files.listSkillFiles({ skillPath: global }, ctx));
			},
			reader,
			s.home,
		);
		await refused(usingFiles(async () => null, reader, HOME_FOLDER));
	});

	it("withdraws writes on an existing hold when Use becomes Read", async () => {
		await usingFiles(async (files, ctx) => {
			assert.equal(files.canWrite.value, true);
			await s.n.role(session, session, { kind: "person", person: editor.person }, "viewer");
			await until(files.canWrite, (value) => !value, within("Use taken back", ctx));
			await refused(files.createSkill(NEW_SKILL, ctx));
		});
	});

	it("denies outsiders, the session's own agent and the server", async () => {
		const person = await s.n.things.createPerson({ name: "Mia", madeBy: BY }, context);
		await refused(usingFiles(async () => null, { kind: "person", person, name: "Mia" }));
		for (const principal of [{ kind: "worker", session }, { kind: "server" }] as const) {
			await assert.rejects(
				usingFiles(async () => null, principal),
				(error) =>
					isChordError(error, "forbidden") && error.message === "prompt: prompt file management is for people",
			);
		}
	});
});
