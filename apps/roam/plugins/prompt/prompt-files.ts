// Prompt files at one location, inspected and managed by people on the location's machine.

import {
	arr,
	bool,
	int,
	KindName,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	type Static,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ListedFolder, ListedMachine, LookWithin } from "./listed-location.ts";
import { promptPlugin } from "./plugin.ts";
import { SkillSource } from "./skills-list.ts";
import { TemplateSource } from "./templates-list.ts";

/** One file in a skill. Paths within the skill use forward slashes, sizes are in bytes. */
export const PromptSkillFile = obj({
	relativePath: str(),
	fullPath: str(),
	kind: oneOf("doc", "script", "reference"),
	runtime: opt(str()),
	size: int(),
});

/** One file in a skill (see `PromptSkillFile`). */
export type PromptSkillFile = Static<typeof PromptSkillFile>;

const Path = str({ min: 1, max: 4096 });
const Description = str({ min: 1, max: 500 });
const Body = str({ max: 65536 });

/** Use on the machine permits changes. Read alone permits inspection within the place's folders. */
export const PromptFiles = promptPlugin.remote("files", {
	version: 1,
	params: { workspace: WorkspaceId, machine: ListedMachine, folder: ListedFolder },
	hostAddress: () => Server(),
	admission: obj({ kind: KindName, within: LookWithin, canWrite: bool() }),
	state: { canWrite: bool() },
	methods: {
		/** The skill's document first, then its other files in path order, up to 200 files in all. */
		listSkillFiles: method(obj({ skillPath: Path }), obj({ rootDir: str(), files: arr(PromptSkillFile) })),
		/** Up to 128 KiB of UTF-8 text, with the full size in bytes. */
		readFile: method(obj({ path: Path }), obj({ path: str(), content: str(), truncated: bool(), size: int() })),
		/** Creates a new skill directory and its SKILL.md. */
		createSkill: method(
			obj({
				source: SkillSource,
				slug: str({ min: 1, max: 64, pattern: "^[a-z0-9][a-z0-9-]*$" }),
				name: str({ min: 1, max: 100 }),
				description: Description,
				body: Body,
			}),
			obj({ path: str(), dir: str() }),
		),
		/** Removes a discovered skill's directory and contents, or its single loose file. */
		deleteSkill: method(obj({ path: Path }), nul()),
		/** Creates a new template without replacing a file or a composer command. */
		createTemplate: method(
			obj({
				source: TemplateSource,
				name: str({ min: 1, max: 64, pattern: "^[a-z0-9][a-z0-9_-]*$" }),
				description: Description,
				argumentHint: opt(str({ max: 200 })),
				body: Body,
			}),
			obj({ path: str() }),
		),
		/** Removes one discovered prompt template. */
		deleteTemplate: method(obj({ path: Path }), nul()),
	},
});
