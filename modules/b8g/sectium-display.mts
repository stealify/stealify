/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/display/sectium-display/sectium-display.mts
 *
 * Lookup-First BlastTriplet Controller for `b8g/display/sectium`
 * (Native 1024x640 24-bit TrueColor RGBA Omarchy / Hyprland Desktop Compositor).
 *
 * Reflects `awesome-os/b8g-display-win32@win64` in `.awesome-oci/blobs/triplet/`
 * FIRST via `stack-resolver.mts` (`ensureUnit`) and only compiles on miss.
 *
 * Usage:
 *   node interface/display/sectium-display/sectium-display.mts --selftest
 */
import { ensureUnit, resolveByLabel } from '../../stealify-lang/stack-resolver.mts';

export const SECTIUM_THEMES = [
  'tokyo-night',
  'catppuccin',
  'gruvbox',
  'nord',
  'rose-pine',
] as const;

export type SectiumTheme = (typeof SECTIUM_THEMES)[number];

export const SECTIUM_SPEC = Object.freeze({
  label: 'awesome-os/b8g-display-win32@win64',
  ociRef: 'b8g/display/sectium',
  width: 1024,
  height: 640,
  themes: SECTIUM_THEMES,
});

export async function ensureSectiumDisplay(opts: { remoteCas?: boolean } = {}) {
  return await ensureUnit(SECTIUM_SPEC.label, opts);
}

const IS_MAIN =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/sectium-display.mts');

if (IS_MAIN && process.argv.includes('--selftest')) {
  const spec = await resolveByLabel(SECTIUM_SPEC.label);
  if (!spec) throw new Error(`Missing ${SECTIUM_SPEC.label} in stack-resolver`);
  console.log(
    `[sectium-display.mts] PASS: ${spec.label} triplet=${spec.triplet} ` +
    `cas=${spec.casCached ? 'HIT' : 'COLD'} themes=${SECTIUM_THEMES.length}`,
  );
}
