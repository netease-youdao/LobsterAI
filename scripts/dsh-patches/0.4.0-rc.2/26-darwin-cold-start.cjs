'use strict';

// Share the bounded installation reads and on-demand reporter / subprocess
// imports with Windows. Linux keeps the upstream loader.
module.exports = {
  ...require('./26-win32-cold-start.cjs'),
  platform: 'darwin',
};
