import { type RefObject, useEffect, useState } from "react";

// Intersection alone cannot see an opaque drawer above the canvas. The pane supplies that separately.
export function usePictureVisibility(
	element: RefObject<HTMLElement | null>,
	covered: boolean,
) {
	const [visible, set] = useState(() => !document.hidden);
	useEffect(() => {
		const node = element.current;
		if (!node) return;
		let intersects = true;
		const change = () => set(!document.hidden && intersects);
		const observer = new IntersectionObserver(([entry]) => {
			intersects =
				entry.isIntersecting &&
				entry.intersectionRect.width > 0 &&
				entry.intersectionRect.height > 0;
			change();
		});
		observer.observe(node);
		document.addEventListener("visibilitychange", change);
		change();
		return () => {
			observer.disconnect();
			document.removeEventListener("visibilitychange", change);
		};
	}, [element]);
	return visible && !covered;
}
