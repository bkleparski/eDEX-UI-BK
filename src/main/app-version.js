'use strict';

// The public version stays `0.4.21` for at most 24 h, while daily fixes
// increment the macOS build number (`build.mac.bundleVersion`). The HUD must
// show the full build so two installed copies can be told apart.
function fullVersion(packageJson = require('../../package.json')) {
  const version = typeof packageJson?.version === 'string' ? packageJson.version : '';
  const build = typeof packageJson?.build?.mac?.bundleVersion === 'string'
    ? packageJson.build.mac.bundleVersion : '';
  if (build && (!version || build.startsWith(version + '.'))) return build;
  return version;
}

module.exports = { fullVersion };
