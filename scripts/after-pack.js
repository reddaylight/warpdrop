'use strict';

const path = require('path');
const { execFileSync } = require('child_process');

/**
 * Ad-hoc deep codesign on macOS before DMG/ZIP creation so that:
 * 1. Info.plist (including NSLocalNetworkUsageDescription & CFBundleIdentifier) is bound to the signature.
 * 2. macOS Sequoia/Tahoe cleanly persists Local Network permission for com.warpdrop.lan.
 */
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin' || process.platform !== 'darwin') {
    return;
  }
  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  console.log(`  • ad-hoc signing macOS bundle: ${appPath}`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
};
