// 只在干净的 Windows 测试账户运行。通过真实 WinUI 窗口启动服务，测试不预建实例或模拟管道。
using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FlaUI.Core.Definitions;
using Pi.Core;

namespace Pi.UITests;

[TestClass]
[TestCategory("Hooty")]
[DoNotParallelize]
public sealed class HootyTests
{
	public TestContext TestContext { get; set; } = null!;

	[TestMethod]
	public async Task ReopeningTheAppKeepsOneAuthenticatedLocalServer()
	{
		bool portable = Environment.GetEnvironmentVariable("HOOTY_DESKTOP_RELEASE") == "portable";
		string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
			portable ? "Hooty.DesktopPortable" : AppVariant.Dev.Name);
		Assert.IsFalse(Directory.Exists(folder), "Run only in a clean test account");
		string app = Path.GetDirectoryName(PiApp.Executable)!;
		Assert.IsFalse(Directory.Exists(Path.Combine(app, "StandIn")));
		var runtime = new HootyRuntime(app, folder);
		using var manifest = JsonDocument.Parse(File.ReadAllBytes(
			Path.Combine(app, "runtime", "node_modules", "@earendil-works", "pi-roam", "build.json")));
		string build = manifest.RootElement.GetProperty("build").GetString()!;
		string profile = PiApp.NewDataFolder();
		try
		{
			void Open()
			{
				using var window = PiApp.LaunchWithWebViewData(profile);
				WaitForHooty(window, portable ? "Hooty" : "Hooty Dev");
			}

			Open();
			string path = PiDataDirectory.RealPath(runtime.DataDirectory);
			var channel = new LocalPiChannel(path, PiDataDirectory.Key(path), build);
			var origin = await channel.ConnectAsync(TestContext.CancellationToken);
			// 在两次打开之间生成一条用户链接。第二次应沿用 WebView2 的登录，不得刷新或消费这条链接。
			var link = await channel.OwnerLinkAsync(TestContext.CancellationToken);
			Open();
			Assert.AreEqual(origin, await channel.ConnectAsync(TestContext.CancellationToken));
			using var client = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false })
			{
				Timeout = TimeSpan.FromSeconds(10),
			};
			using var signedIn = await client.PostAsJsonAsync(link.GetLeftPart(UriPartial.Path),
				new { token = link.Fragment[1..] }, TestContext.CancellationToken);
			Assert.AreEqual(HttpStatusCode.OK, signedIn.StatusCode);
			using var list = JsonDocument.Parse(await Command(runtime, "plugin", "list", "--json"));
			var plugins = list.RootElement.GetProperty("plugins").EnumerateArray()
				.Where(p => p.GetProperty("state").GetString() == "loaded")
				.Select(p => p.GetProperty("name").GetString()!)
				.Where(name => name.StartsWith("hooty.", StringComparison.Ordinal)).ToArray();
			CollectionAssert.AreEquivalent(new[] { "hooty.ui", "hooty.browser" }, plugins);
		}
		finally
		{
			try
			{
				if (Directory.Exists(runtime.DataDirectory)) await Command(runtime, "stop");
			}
			finally
			{
				PiApp.RemoveFolder(profile);
			}
		}
	}

	internal static void WaitForHooty(PiApp window, string title)
	{
		Assert.AreEqual(title, window.Window.Title);
		PiApp.Until(() => $"the real Hooty page (cover={window.CoverUp}, state={window.CoverSays})", () =>
		{
			if (window.Window.FindFirstDescendant(cf => cf.ByAutomationId("runtime-failed")) is { } failure)
			{
				var text = failure.FindAllDescendants(cf => cf.ByControlType(ControlType.Text));
				Assert.Fail($"Hooty startup failed: {string.Join(" ", text.Select(item => item.Name))}");
			}
			return window.CoverUp == false &&
				window.Window.FindFirstDescendant(cf => cf.ByControlType(ControlType.Document)) is not null;
		}, TimeSpan.FromMinutes(2));
	}

	internal static async Task<string> Command(HootyRuntime runtime, params string[] args)
	{
		var command = runtime.StartCommand();
		string launcher = command.ArgumentList[0];
		command.ArgumentList.Clear();
		foreach (string arg in new[] { launcher }.Concat(args).Concat(["--dir", runtime.DataDirectory]))
			command.ArgumentList.Add(arg);
		using var process = Process.Start(command)!;
		using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(60));
		var result = process.StandardOutput.ReadToEndAsync(deadline.Token);
		var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null, deadline.Token);
		await Task.WhenAll(process.WaitForExitAsync(deadline.Token), result, errors);
		Assert.AreEqual(0, process.ExitCode, args[0]);
		return await result;
	}
}
