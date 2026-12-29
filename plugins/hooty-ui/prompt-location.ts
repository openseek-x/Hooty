// 解析全局或项目设置页对应的工作机位置，用于列出技能、提示词模板与 AGENTS.md 文件。

import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { HOME_FOLDER } from "@earendil-works/pi-roam/v1/prompt";
import { useErrorText, useThings } from "@earendil-works/pi-roam/v1/web";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { useMemo } from "react";

/** 新会话默认所在位置：读取中、无权限、失败，或明确的机器与目录。 */
export type PromptLocation =
	| { readonly kind: "reading" }
	| { readonly kind: "denied" }
	| { readonly kind: "failed"; readonly error: string }
	| { readonly kind: "at"; readonly machine: MachineId; readonly folder: string };

const READING: PromptLocation = { kind: "reading" };
const DENIED: PromptLocation = { kind: "denied" };

/** 跟随最近的会话默认位置，未配置时回退到本设备主目录（与上游 `useNewSessionHere` 一致）。 */
export function usePromptLocation(workspace: WorkspaceId): PromptLocation {
	const nearest = useNearestDefaults(workspace);
	const home = useHomeLocation(workspace);
	const at = nearest.kind === "ready" ? nearest.defaults?.location : undefined;
	const machine = at?.kind === "folder" ? at.location.machine : at?.machine;
	const folder =
		at?.kind === "folder" ? at.location.folder : at === undefined || at === null ? undefined : HOME_FOLDER;
	const placed = useMemo<PromptLocation | undefined>(
		() => (machine === undefined || folder === undefined ? undefined : { kind: "at", machine, folder }),
		[machine, folder],
	);
	switch (nearest.kind) {
		case "loading":
			return READING;
		case "failed":
			return nearest;
		case "ready":
			return placed ?? home;
	}
}

function useHomeLocation(workspace: WorkspaceId): PromptLocation {
	const errorText = useErrorText();
	const devices = useThings(workspace, { kind: ThisDevice });
	return useMemo<PromptLocation>(() => {
		switch (devices.kind) {
			case "loading":
				return READING;
			case "unavailable":
				return DENIED;
			case "failed":
				return { kind: "failed", error: errorText(devices.error) };
			case "ready": {
				const device = devices.rows[0]?.thing as MachineId | undefined;
				return device === undefined ? DENIED : { kind: "at", machine: device, folder: HOME_FOLDER };
			}
		}
	}, [devices, errorText]);
}
