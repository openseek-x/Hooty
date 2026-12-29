// 在没有 Windows 桌面的机器上也能检查真实启动参数、安装边界和管道状态判定。
using System.Diagnostics;
using System.Text.Json;
using Pi.Core;

namespace Pi.Core.Tests;

[TestClass]
public sealed class HootyRuntimeTests
{
	public TestContext TestContext { get; set; } = null!;

	[TestMethod]
	public void LaunchUsesOnlyTheBundledRuntimeAndTheVariantsOwnData()
	{
		string app = Path.Combine(Path.GetTempPath(), "Hooty 安装 & 测试");
		var folders = new List<string>();
		foreach (var variant in AppVariant.All)
		{
			string folder = Path.Combine(Path.GetTempPath(), variant.Name);
			var runtime = new HootyRuntime(app, folder);
			var command = runtime.StartCommand();
			string data = Path.Combine(folder, "instances", "default");
			folders.Add(runtime.DataDirectory);
			Assert.AreEqual(Path.Combine(app, "runtime", "node.exe"), command.FileName);
			Assert.IsFalse(command.UseShellExecute);
			Assert.IsTrue(command.CreateNoWindow);
			Assert.IsTrue(command.RedirectStandardOutput && command.RedirectStandardError);
			foreach (string name in new[] { "PI_ROAM_PI_DIRS", "PI_ROAM_HAND_OVER", "HOOTY_COMPUTER_FD",
				"NODE_OPTIONS", "NODE_PATH", "ESBUILD_BINARY_PATH", "HOOTY_APP_VERSION" })
				Assert.IsFalse(command.Environment.ContainsKey(name), name);
			Assert.AreEqual("1", command.Environment["HOOTY_BROWSER_HEADLESS"]);
			Assert.AreEqual(Path.Combine(app, "runtime", "chromium", "chrome-headless-shell.exe"),
				command.Environment["HOOTY_CHROMIUM_BIN"]);
			CollectionAssert.AreEqual(new[]
			{
				Path.Combine(app, "runtime", "node_modules", "@earendil-works", "pi-roam", "dist", "pi-roam.js"),
				"start", "--dir", data, "--host", "127.0.0.1",
			}, command.ArgumentList.ToArray());
		}
		Assert.AreNotEqual(folders[0], folders[1]);
	}

	[TestMethod]
	public void AnOlderServerOrABrokenDesktopPluginCannotMasqueradeAsTheNewBuild()
	{
		const string current = """{"build":"42","host":"127.0.0.1","failing":[]}""";
		using var status = JsonDocument.Parse(current);
		HootyRuntime.CheckStatus(status.RootElement, "42");
		var old = Assert.ThrowsExactly<LocalPiException>(() => HootyRuntime.CheckStatus(status.RootElement, "43"));
		Assert.AreEqual(LocalPiFailure.DifferentBuild, old.Failure);
		foreach (string value in new[] { "null", current.Replace("127.0.0.1", "0.0.0.0"), current.Replace("[]", "[\"hooty.ui\"]"),
			current.Replace("[]", "[\"hooty.browser\"]"), current.Replace("[]", "null") })
		{
			using var failed = JsonDocument.Parse(value);
			var error = Assert.ThrowsExactly<LocalPiException>(() => HootyRuntime.CheckStatus(failed.RootElement, "42"));
			Assert.AreEqual(LocalPiFailure.InvalidRuntime, error.Failure);
		}
	}

	sealed class ExistingChannel(LocalPiFailure? failure) : IPiChannel
	{
		public string Key => "test";
		public int Connections { get; private set; }

		public Task<Uri> ConnectAsync(CancellationToken cancellation)
		{
			Connections++;
			if (failure is { } reason) throw new LocalPiException(reason, "test");
			return Task.FromResult(new Uri("http://127.0.0.1:4321"));
		}

		public Task<Uri> OwnerLinkAsync(CancellationToken cancellation) =>
			throw new AssertFailedException("Opening a channel must not renew an owner link");
	}

	static string PreparePackage(DirectoryInfo app)
	{
		string root = Path.Combine(app.FullName, "runtime");
		string roam = Path.Combine(root, "node_modules", "@earendil-works", "pi-roam");
		// 占位文件不能执行。只要尝试运行 start，本测试就会失败。
		foreach (string file in new[] { Path.Combine(root, "node.exe"),
			Path.Combine(root, "chromium", "chrome-headless-shell.exe"), Path.Combine(roam, "dist", "pi-roam.js"),
			Path.Combine(roam, "plugins", "hooty-ui", "plugin.json"),
			Path.Combine(roam, "plugins", "hooty-browser", "plugin.json") })
		{
			Directory.CreateDirectory(Path.GetDirectoryName(file)!);
			File.WriteAllText(file, "");
		}
		File.WriteAllText(Path.Combine(roam, "build.json"), """{"build":"42"}""");
		return roam;
	}

	[TestMethod]
	public async Task AnExistingServerIsCheckedWithoutRunningStartOrReplacingAnOwnerLink()
	{
		var app = Directory.CreateTempSubdirectory("hooty-existing-");
		try
		{
			var runtime = new HootyRuntime(app.FullName, app.FullName);
			Directory.CreateDirectory(runtime.DataDirectory);
			string roam = PreparePackage(app);
			foreach (var failure in new LocalPiFailure?[] { null, LocalPiFailure.Starting, LocalPiFailure.Unproven,
				LocalPiFailure.DifferentBuild, LocalPiFailure.InvalidRuntime, LocalPiFailure.Silent, LocalPiFailure.Unexpected })
			{
				var channel = new ExistingChannel(failure);
				Task<IPiChannel> Open() => runtime.OpenAsync((directory, build) =>
				{
					Assert.AreEqual(runtime.DataDirectory, directory);
					Assert.AreEqual("42", build);
					return channel;
				}, TestContext.CancellationToken);
				if (failure is null or LocalPiFailure.Starting)
					Assert.AreSame(channel, await Open());
				else
					Assert.AreEqual(failure, (await Assert.ThrowsExactlyAsync<LocalPiException>(Open)).Failure);
				Assert.AreEqual(1, channel.Connections);
			}
			File.Delete(Path.Combine(roam, "plugins", "hooty-ui", "plugin.json"));
			await Assert.ThrowsExactlyAsync<InvalidDataException>(() =>
				runtime.OpenAsync((_, _) => new ExistingChannel(null), TestContext.CancellationToken));
		}
		finally
		{
			app.Delete(recursive: true);
		}
	}

	[TestMethod]
	public async Task DefaultInstanceCannotFollowALinkToAnotherPi()
	{
		var app = Directory.CreateTempSubdirectory("hooty-link-");
		try
		{
			PreparePackage(app);
			var runtime = new HootyRuntime(app.FullName, Path.Combine(app.FullName, "profile"));
			var parent = app;
			foreach (string name in new[] { "profile", "instances", "default" })
			{
				var target = parent.CreateSubdirectory("original");
				var link = Path.Combine(parent.FullName, name);
				if (OperatingSystem.IsWindows())
				{
					// 用普通账户也能创建目录联接，不依赖开发者模式。
					using var junction = Process.Start(new ProcessStartInfo("cmd.exe", $"/d /c mklink /J {name} original")
					{
						WorkingDirectory = parent.FullName,
						UseShellExecute = false,
					})!;
					await junction.WaitForExitAsync(TestContext.CancellationToken);
					Assert.AreEqual(0, junction.ExitCode);
				}
				else Directory.CreateSymbolicLink(link, target.FullName);
				await Assert.ThrowsExactlyAsync<UnauthorizedAccessException>(() =>
					runtime.OpenAsync((_, _) => throw new AssertFailedException("Unexpected channel"),
						TestContext.CancellationToken));
				Assert.AreEqual(0, target.GetFileSystemInfos().Length);
				Directory.Delete(link);
				parent = parent.CreateSubdirectory(name);
			}
		}
		finally
		{
			app.Delete(recursive: true);
		}
	}

	[TestMethod]
	public async Task AnIncompletePackageDoesNotStartAnyExternalProgram()
	{
		var app = Directory.CreateTempSubdirectory("hooty-runtime-");
		try
		{
			var runtime = new HootyRuntime(app.FullName, app.FullName);
			Task<IPiChannel> Open() => runtime.OpenAsync((_, _) => throw new AssertFailedException("Unexpected channel"),
				TestContext.CancellationToken);
			await Assert.ThrowsExactlyAsync<DirectoryNotFoundException>(Open);
			string roam = Path.Combine(app.FullName, "runtime", "node_modules", "@earendil-works", "pi-roam");
			Directory.CreateDirectory(roam);
			foreach (string content in new[] { "null", "{}", """{"build":"42"}""" })
			{
				await File.WriteAllTextAsync(Path.Combine(roam, "build.json"), content, TestContext.CancellationToken);
				await Assert.ThrowsExactlyAsync<InvalidDataException>(Open);
			}
			Assert.IsFalse(Directory.Exists(runtime.DataDirectory));
		}
		finally
		{
			app.Delete(recursive: true);
		}
	}
}
