// Hooty：上游的测试测的是云端各项功能都有时的样子，我们的云端现在没有那么多。引入这个文件，这个测试进程里就当作全有。
// 测“没有时该藏起来”的，在 `plugins/radius/test/missing-features.test.tsx`。

import { HOOTY_CLOUD, type HootyCloudFeature } from "@earendil-works/pi-roam/v1";

for (const feature of Object.keys(HOOTY_CLOUD.has) as HootyCloudFeature[]) HOOTY_CLOUD.has[feature] = true;
