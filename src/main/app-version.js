'use strict';

// electron-builder strips build settings and retains extraMetadata at the root.
function fullVersion(packageJson = require('../../package.json')) {
  const version = typeof packageJson?.version === 'string' ? packageJson.version : '';
  const build = packageJson?.build?.mac?.bundleVersion ?? packageJson?.bundleVersion;
  const base = version.replace(/-dev$/, '');
  if (typeof build === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(build)
      && (!version || build.slice(0, build.lastIndexOf('.')) === base)) return build;
  return version;
}

module.exports = { fullVersion };
