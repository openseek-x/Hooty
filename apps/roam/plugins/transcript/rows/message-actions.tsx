import { Tooltip } from "@earendil-works/elanor-react";
import { useNarrowViewport } from "@earendil-works/pi-roam/v1/web";
import type { ReactElement } from "react";

/**
 * A press on an action of an answer's foot leaves the focus where it is (the composer: on a phone the keyboard stays
 * up, which a copy would close), and the button does not keep it. Both the pointer's press and the mouse's: iOS moves
 * the focus at the mouse event it makes after a tap, which a pointer's leaves alone. A key still presses the button
 * when it has the focus.
 */
export const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

/**
 * An action of an answer's foot, `children`, with `label` as its tooltip on a desktop (a pointer resting on it); none
 * on a phone, where there is no pointer to rest.
 */
export function ActionTip({ label, children }: { readonly label: string; readonly children: ReactElement }) {
	const narrow = useNarrowViewport();
	return (
		<Tooltip.Root disabled={narrow}>
			<Tooltip.Trigger render={children} />
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup>{label}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}
