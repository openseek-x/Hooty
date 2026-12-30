// 只替换这次 Bash 调用的进程入口，保留原工具的命令审批、超时、取消和输出限制。
import { forbidden } from "@earendil-works/pi-roam/v1";
import { type ExecutionEnv, projectCommand, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";

export function projectShell(api: ToolExecutionApi, root: string): ToolExecutionApi {
	const env = api.env!;
	const exec: ExecutionEnv["exec"] = (command, options, ctx) => {
		if (typeof command !== "string") throw forbidden("hooty: expected a Bash command");
		const { argv, ...sandbox } = projectCommand(root, command);
		return env.exec(argv, { ...options, ...sandbox, cwd: root }, ctx);
	};
	return Object.create(api, { env: { value: Object.create(env, { exec: { value: exec } }) } });
}
