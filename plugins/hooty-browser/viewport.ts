/** 宿主允许的视口 CSS 宽度上限。 */
export const VIEWPORT_MAX_WIDTH = 3840;
/** 宿主允许的视口 CSS 高度上限。 */
export const VIEWPORT_MAX_HEIGHT = 2400;

/** 视口逻辑尺寸对应的画面像素尺寸。 */
export function viewportPixels(
	width: number,
	height: number,
	scale: number,
): { width: number; height: number } {
	return { width: width * scale, height: height * scale };
}

/**
 * 选择画面的像素倍率。高分屏（如 Retina）按 2 倍渲染以保持清晰；
 * 超过宿主像素上限或普通屏退回 1 倍，避免截帧与编码负担过大。
 */
export function viewportScale(
	devicePixelRatio: number,
	width: number,
	height: number,
): number {
	const wanted = devicePixelRatio > 1 ? 2 : 1;
	const pixels = viewportPixels(width, height, wanted);
	return pixels.width <= VIEWPORT_MAX_WIDTH &&
		pixels.height <= VIEWPORT_MAX_HEIGHT
		? wanted
		: 1;
}
