// 仅供一次性 Windows runner 使用。测试从开始菜单入口启动签名后的真实安装包。
using System.Runtime.InteropServices;
using Pi.Core;
using Windows.ApplicationModel;
using Windows.Management.Deployment;

namespace Pi.UITests;

[TestClass]
[TestCategory("HootyInstall")]
[DoNotParallelize]
public sealed class HootyInstallTests
{
	static string Required(string name) =>
		Environment.GetEnvironmentVariable(name) ?? throw new InvalidOperationException($"Missing {name}");

	[TestMethod]
	public async Task SignedPackageInstallsStartsUpgradesAndUninstalls()
	{
		Assert.AreEqual("github-hosted", Required("HOOTY_RUNNER"));
		var packages = new PackageManager();
		var variant = AppVariant.All.Single(item => item.Name == Required("HOOTY_PACKAGE_NAME"));
		string publisher = Required("HOOTY_PACKAGE_PUBLISHER");
		var expected = Version.Parse(Required("HOOTY_PACKAGE_VERSION"));
		string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), variant.Name);
		var runtime = new HootyRuntime(Path.GetDirectoryName(PiApp.Executable)!, folder);
		string marker = Path.Combine(runtime.DataDirectory, $"upgrade-{Guid.NewGuid():N}");
		Package? Installed() => packages.FindPackagesForUser(string.Empty, variant.Name, publisher).SingleOrDefault();

		async Task<Version> InstallAndOpen(string path)
		{
			var result = await packages.AddPackageByUriAsync(new Uri(path), new AddPackageOptions());
			if (result.ExtendedErrorCode is not null) throw new InvalidOperationException(result.ErrorText);
			var package = Installed();
			Assert.IsNotNull(package);
			var version = package.Id.Version;
			Assert.AreEqual(RuntimeInformation.OSArchitecture.ToString().ToLowerInvariant(),
				package.Id.Architecture.ToString().ToLowerInvariant());
			try
			{
				using var window = PiApp.LaunchPackaged(package.Id.FamilyName + "!Pi");
				HootyTests.WaitForHooty(window, variant.DisplayName);
			}
			finally
			{
				// 关闭窗口保留后台。升级前用同一构建的 CLI 停止本次实例，释放旧包的文件。
				if (Directory.Exists(runtime.DataDirectory)) await HootyTests.Command(runtime, "stop");
			}
			return new Version(version.Major, version.Minor, version.Build, version.Revision);
		}

		Assert.IsNull(Installed(), "Refusing to replace an existing installation");
		try
		{
			if (variant == AppVariant.Dev)
			{
				var first = await InstallAndOpen(Required("HOOTY_PREVIOUS_BUNDLE"));
				Assert.IsTrue(first < expected);
				File.WriteAllText(marker, "preserve");
			}
			Assert.AreEqual(expected, await InstallAndOpen(Required("HOOTY_BUNDLE")));
			if (variant == AppVariant.Dev) Assert.AreEqual("preserve", File.ReadAllText(marker));
		}
		finally
		{
			if (Installed() is { } installed)
			{
				var result = await packages.RemovePackageAsync(installed.Id.FullName);
				if (result.ExtendedErrorCode is not null) throw new InvalidOperationException(result.ErrorText);
			}
		}
		Assert.IsNull(Installed());
		if (variant == AppVariant.Dev)
		{
			Assert.AreEqual("preserve", File.ReadAllText(marker));
			File.Delete(marker);
		}
	}
}
