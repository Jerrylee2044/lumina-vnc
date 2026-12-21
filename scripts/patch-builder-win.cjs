const fs = require('fs');
const path = require('path');

const target = path.join(__dirname, '..', 'node_modules', 'app-builder-lib', 'out', 'targets', 'nsis', 'NsisTarget.js');
let source = fs.readFileSync(target, 'utf8');
if (source.includes('LUMINA_JS_UNINSTALLER')) {
  console.log('[patch-builder-win] NSIS uninstaller patch already applied');
  process.exit(0);
}
const needle = `        else {
            const wineVm = new WineVm_1.WineVmManager((_a = packager.config.toolsets) === null || _a === void 0 ? void 0 : _a.wine);
            await wineVm.exec(installerPath, [], { env: { __COMPAT_LAYER: "RunAsInvoker" } });
        }`;
const replacement = `        else {
            // LUMINA_JS_UNINSTALLER: extract uninstaller in pure JS before falling back to Wine
            try {
                await nsisUtil_1.UninstallerReader.exec(installerPath, uninstallerPath);
            }
            catch (error) {
                const wineVm = new WineVm_1.WineVmManager((_a = packager.config.toolsets) === null || _a === void 0 ? void 0 : _a.wine);
                await wineVm.exec(installerPath, [], { env: { __COMPAT_LAYER: "RunAsInvoker" } });
            }
        }`;
if (!source.includes(needle)) {
  console.error('[patch-builder-win] target block not found; electron-builder version may have changed');
  process.exit(1);
}
source = source.replace(needle, replacement);
fs.writeFileSync(target, source, 'utf8');
console.log('[patch-builder-win] patched NSIS target to use pure-JS uninstaller extraction');
