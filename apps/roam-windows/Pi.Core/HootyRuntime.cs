// 仅默认入口管理随包后台。指定 --pi 或 --dir 的实例由调用者管理。
using System.Diagnostics;
using System.Text.Json;

namespace Pi.Core;

public sealed class HootyRuntime(string appDirectory, string dataFolder)
{
	readonly string runtime = Path.Combine(appDirectory, "runtime");
	public string DataDirectory => Path.Combine(dataFolder, "instances", "default");
	string Roam => Path.Combine(runtime, "node_modules", "@earendil-works", "pi-roam");
	string Launcher => Path.Combine(Roam, "dist", "pi-roam.js");
	string Browser => Path.Combine(runtime, "chromium", "chrome-headless-shell.exe");

	/// <summary>沿用 Pi 的命名管道互斥和已有实例发现，多个窗口同时打开也使用同一个目录。</summary>
	public ProcessStartInfo StartCommand()
	{
		var command = new ProcessStartInfo(Path.Combine(runtime, "node.exe"))
		{
			WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
			UseShellExecute = false,
			CreateNoWindow = true,
			RedirectStandardOutput = true,
			RedirectStandardError = true,
			ArgumentList =
			{
				// 独立目录首次启动自动挑选并保存端口，后续复用同一来源的 WebView2 登录状态。
				Launcher, "start", "--dir", DataDirectory, "--host", "127.0.0.1",
			},
		};
		// 不继承开发机的预加载、后台控制通道和程序覆盖路径。保留用户给模型配置的环境变量。
		foreach (string name in command.Environment.Keys.ToArray())
		{
			if (name.StartsWith("PI_ROAM_", StringComparison.OrdinalIgnoreCase) ||
				name.StartsWith("HOOTY_COMPUTER_", StringComparison.OrdinalIgnoreCase))
				command.Environment.Remove(name);
		}
		foreach (string name in new[] { "NODE_OPTIONS", "NODE_PATH", "ESBUILD_BINARY_PATH", "HOOTY_APP_VERSION" })
			command.Environment.Remove(name);
		command.Environment["HOOTY_INSTANCE_PURPOSE"] = "personal";
		command.Environment["HOOTY_CHROMIUM_BIN"] = Browser;
		command.Environment["HOOTY_BROWSER_HEADLESS"] = "1";
		return command;
	}

	/// <summary>先认证已有服务。重复执行 start 会生成新登录链接，使用户手中的链接失效。</summary>
	public async Task<IPiChannel> OpenAsync(Func<string, string, IPiChannel> channelAt, CancellationToken cancellation)
	{
		// --dir 会跟随目录联接。默认入口只能管理自己的目录，不能接管链接指向的 Pi。
		foreach (var path in new[] { dataFolder, Path.Combine(dataFolder, "instances"), DataDirectory })
			if (new DirectoryInfo(path).LinkTarget is not null)
				throw new UnauthorizedAccessException($"The Hooty data directory is redirected: {path}");

		using var manifest = JsonDocument.Parse(
			await File.ReadAllBytesAsync(Path.Combine(Roam, "build.json"), cancellation));
		var command = StartCommand();
		if (manifest.RootElement.ValueKind != JsonValueKind.Object ||
			!manifest.RootElement.TryGetProperty("build", out var build) ||
			build.ValueKind != JsonValueKind.String || build.GetString() is not { Length: > 0 } expected ||
			!File.Exists(command.FileName) || !File.Exists(Launcher) || !File.Exists(Browser) ||
			!File.Exists(Path.Combine(Roam, "plugins", "hooty-ui", "plugin.json")) ||
			!File.Exists(Path.Combine(Roam, "plugins", "hooty-browser", "plugin.json")))
			throw new InvalidDataException("Incomplete Hooty runtime");

		cancellation.ThrowIfCancellationRequested();
		if (Directory.Exists(DataDirectory))
		{
			var existing = channelAt(DataDirectory, expected);
			try
			{
				await existing.ConnectAsync(cancellation);
				return existing;
			}
			catch (LocalPiException error) when (error.Failure == LocalPiFailure.Starting)
			{
				// 另一个窗口已经启动后台，交给现有窗口状态机等待它就绪。
				return existing;
			}
			catch (LocalPiException error) when (error.Failure == LocalPiFailure.NoPi)
			{
				// 只有管道不存在或已关闭才启动。版本不符、认证失败或超时都直接告知窗口。
			}
		}
		await StartAsync(command, cancellation);
		cancellation.ThrowIfCancellationRequested();
		// 首次启动后重新解析实际路径，确保命名管道和 WebView2 使用同一个目录。
		var started = channelAt(DataDirectory, expected);
		await started.ConnectAsync(cancellation);
		return started;
	}

	/// <summary>启动器退出后，后台由 Pi 自己的 supervisor 持有。窗口关闭不结束会话或定时任务。</summary>
	static async Task StartAsync(ProcessStartInfo command, CancellationToken cancellation)
	{
		cancellation.ThrowIfCancellationRequested();
		using var process = Process.Start(command)!;
		// start 输出一次性登录链接。只排空管道，窗口再通过已有的认证通道申请自己的链接。
		using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
		deadline.CancelAfter(TimeSpan.FromMinutes(2));
		var output = process.StandardOutput.BaseStream.CopyToAsync(Stream.Null, deadline.Token);
		var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null, deadline.Token);
		try
		{
			// Windows 匿名管道的读取可能在进程关闭写端后才结束。先等待进程，取消时先结束它。
			await process.WaitForExitAsync(deadline.Token);
			await Task.WhenAll(output, errors).WaitAsync(deadline.Token);
		}
		catch (OperationCanceledException)
		{
			// 只结束自己启动的短命令，不能连带终止已被另一个窗口复用的后台。
			if (!process.HasExited) process.Kill();
			throw;
		}
		if (process.ExitCode != 0) throw new IOException($"Hooty start exited with code {process.ExitCode}");
	}

	/// <summary>已运行的服务可能来自升级前的包，不能把旧页面当作当前版本，也不能自动杀掉任务。</summary>
	public static void CheckStatus(JsonElement status, string expected)
	{
		if (status.ValueKind != JsonValueKind.Object)
			throw new LocalPiException(LocalPiFailure.InvalidRuntime, "Invalid Hooty status");
		if (!status.TryGetProperty("build", out var build) || build.ValueKind != JsonValueKind.String ||
			build.GetString() != expected)
			throw new LocalPiException(LocalPiFailure.DifferentBuild, "A different Hooty build is running");
		if (!status.TryGetProperty("host", out var host) || host.ValueKind != JsonValueKind.String ||
			host.GetString() != "127.0.0.1" || !status.TryGetProperty("failing", out var failing) ||
			failing.ValueKind != JsonValueKind.Array || failing.EnumerateArray().Any(item =>
				item.ValueKind != JsonValueKind.String || item.GetString() is "hooty.ui" or "hooty.browser"))
			throw new LocalPiException(LocalPiFailure.InvalidRuntime, "Hooty is not ready");
	}
}
