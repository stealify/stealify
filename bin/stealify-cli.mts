/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * bin/stealify-cli.mts — Build driver for the permanent build-once `lib/cli/cli.cc` -> `stealify.exe`.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineBuild, runMain } from '../../lang/src/build-api.mts';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI_CC = resolve(HERE, '..', 'lib', 'cli', 'cli.cc');

export const stealifyCliBuild = defineBuild({
  name: 'stealify',
  lang: 'cpp20',
  emitSource: () => readFileSync(CLI_CC, 'utf8'),
});

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  runMain(stealifyCliBuild);
}
