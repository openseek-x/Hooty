// The app's variants (AppVariant.cs), as Package/variants.conf defines them and the app reads them from its embedded
// copy: each variant's names and window icon; the running app's variant by its package's Name, public only for the
// public variant's, dev for the dev package (also test-signed: the same Name), unpackaged, and any other package (the
// earlier dev app's Earendil.PiDev).
using Pi.Core;

namespace Pi.Core.Tests;

[TestClass]
public sealed class AppVariantTests
{
	[TestMethod]
	public void TheDevVariantIsHootyDev()
	{
		Assert.AreEqual(
			new AppVariant("Hooty.DesktopDev", "Hooty Dev", "hooty-dev-app", "PiDev.ico"), AppVariant.Dev);
	}

	[TestMethod]
	public void ThePublicVariantIsHooty()
	{
		Assert.AreEqual(new AppVariant("Hooty.Desktop", "Hooty", "hooty-app", "Pi.ico"), AppVariant.Public);
	}

	[TestMethod]
	public void ThePublicPackageRunsThePublicVariant()
	{
		Assert.AreSame(AppVariant.Public, AppVariant.Running("Hooty.Desktop"));
	}

	[TestMethod]
	public void EveryOtherPackageAndAnUnpackagedBuildRunTheDevVariant()
	{
		Assert.AreSame(AppVariant.Dev, AppVariant.Running("Hooty.DesktopDev"));
		Assert.AreSame(AppVariant.Dev, AppVariant.Running(null));
		Assert.AreSame(AppVariant.Dev, AppVariant.Running("Earendil.PiDev"));
	}
}
