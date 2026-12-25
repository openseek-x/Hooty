// The environment's action that asks the app's updater to check for updates, as SwiftUI's own actions are made
// (`OpenWindowAction`, `DismissAction`): data and `callAsFunction`, no stored closure, so views that read it compare
// equal from one update to the next. The page's version button asks through it (PageHost.swift, HootyBridge.swift);
// the app hands the updater in (App/PiApp.swift).

import SwiftUI

/// Asks the app's updater to check for updates.
public struct CheckForUpdatesAction {
	/// The updater it asks; none: it asks nothing (a view outside the app, a preview).
	let updater: Updater?

	/// The action that asks `updater`.
	public init(updater: Updater?) {
		self.updater = updater
	}

	/// Asks the updater to check for updates, when it can start a check now: as Check for Updates… in the menus, which
	/// is disabled while a check, a download or a waiting update runs, and before the updater started.
	@MainActor
	public func callAsFunction() {
		guard let updater, updater.canCheckForUpdates else { return }
		updater.checkForUpdates()
	}
}

extension EnvironmentValues {
	/// Asks the app's updater to check for updates: none outside the app.
	@Entry public var checkForUpdates = CheckForUpdatesAction(updater: nil)
}
