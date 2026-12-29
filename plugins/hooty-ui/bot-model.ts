// 派工与群回复沿用普通会话的推理档位。关闭时交给模型提供方处理，不指定档位。
import type { Agent } from "@earendil-works/pi-roam/v1/worker";

export function botModelOptions({ thinkingLevel }: Agent, signal: AbortSignal) {
	return { signal, maxTokens: 4096, ...(thinkingLevel === "off" ? {} : { reasoning: thinkingLevel }) };
}
