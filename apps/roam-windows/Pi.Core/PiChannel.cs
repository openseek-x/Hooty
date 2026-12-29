// 本机窗口通过已认证的命令通道获取页面地址和一次性登录链接，登录链接不能写进日志。
// 默认实例由 HootyRuntime 启动，外部实例保持只连接。
namespace Pi.Core;

/// <summary>The channel to the Pi the app shows.</summary>
public interface IPiChannel
{
	/// <summary>
	/// The key of the Pi's WebView2 profile (PiProfile), known before the Pi answers and the same in every run: a remote
	/// Pi's id (ERNDL-1088); a Pi on this PC's data directory's real path in upper case until its id is readable (the
	/// stand-in's folder for now).
	/// </summary>
	string Key { get; }

	/// <summary>
	/// The Pi's origin (scheme, host and port); throws while no Pi answers, its own timeout among it (the app asks
	/// again). Cancelled through <paramref name="cancellation"/> when the window closes.
	/// </summary>
	Task<Uri> ConnectAsync(CancellationToken cancellation);

	/// <summary>
	/// A fresh one-time owner link of the Pi (Pi Roam's form: <c>/_pi-roam/sign-in/owner/#&lt;token&gt;</c> on its
	/// origin), which signs a browser in: never logged. Throws when the Pi gives
	/// none. Cancelled through <paramref name="cancellation"/> when the window closes.
	/// </summary>
	Task<Uri> OwnerLinkAsync(CancellationToken cancellation);
}
