'use strict';

function sanitizePtyEnv(env) {
  const npmNode = Object.entries(env).find(([key]) => key.toLowerCase() === 'npm_node_execpath')?.[1];
  return Object.fromEntries(Object.entries(env).filter(([key, value]) =>
    !/^(?:npm_(?:config_|package_|lifecycle_)|(?:npm_command|npm_execpath|npm_node_execpath|INIT_CWD)$)/i.test(key)
    && key !== 'NO_COLOR'
    && !(key === 'NODE' && value === npmNode)));
}

module.exports = { sanitizePtyEnv };
