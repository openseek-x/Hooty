// 安装包身份优先。解压版使用独立实例，普通源码构建仍使用开发版目录。
using System.Runtime.InteropServices;
using Pi.Core;
using Package = Windows.ApplicationModel.Package;

namespace Pi;

/// <summary>The package the app runs from, if any.</summary>
static partial class AppPackage
{
	/// <summary>The running package; null when the app runs unpackaged.</summary>
	public static Package? Current { get; } = Find();

	/// <summary>测试用 MSIX 仍按实际包身份选择窗口和数据目录。</summary>
#if HOOTY_PORTABLE
	public static AppVariant Variant { get; } = Current is null
		? AppVariant.Public with { Name = "Hooty.DesktopPortable" }
		: AppVariant.Running(Current.Id.Name);
#else
	public static AppVariant Variant { get; } = AppVariant.Running(Current?.Id.Name);
#endif

	/// <summary>无包身份时，使用构建时确定的数据目录。</summary>
	public static string DataFolder { get; } = Path.Combine(
		Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
		Current?.Id.Name ?? Variant.Name);

	/// <summary>
	/// The running package, asked of Windows first: <c>Package.Current</c> throws in a process without package
	/// identity (<c>GetCurrentPackageFullName</c> answers <c>APPMODEL_ERROR_NO_PACKAGE</c> there).
	/// </summary>
	static Package? Find()
	{
		uint length = 0;
		return GetCurrentPackageFullName(ref length, 0) == AppModelErrorNoPackage ? null : Package.Current;
	}

	const int AppModelErrorNoPackage = 15700;

	[LibraryImport("kernel32.dll")]
	private static partial int GetCurrentPackageFullName(ref uint length, nint name);
}
