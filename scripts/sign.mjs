// Signs the Firefox extension with Mozilla, so release Firefox keeps it
// installed after a restart.
//
//   npm run sign
//
// It is submitted as "unlisted": Mozilla signs it but never shows it on
// addons.mozilla.org. The signed .xpi lands in dist/. Open it in Firefox
// to install it, or to update an installed copy.
//
// The AMO API credentials come from, in this order:
//   1. WEB_EXT_API_KEY and WEB_EXT_API_SECRET (or AMO_JWT_ISSUER and
//      AMO_JWT_SECRET) in the environment
//   2. on macOS, the login Keychain, saved once with
//        security add-generic-password -U -a "$USER" -s route-planner-amo-issuer -w
//        security add-generic-password -U -a "$USER" -s route-planner-amo-secret -w
//      (each command asks for the value, so it never lands in shell history)
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const KEYCHAIN_ISSUER = 'route-planner-amo-issuer';
export const KEYCHAIN_SECRET = 'route-planner-amo-secret';

// Returns the stored value, or '' when there is none (or no Keychain).
function fromKeychain(service, platform = process.platform) {
  if (platform !== 'darwin') return '';
  const result = spawnSync('security', ['find-generic-password', '-s', service, '-w'], {
    encoding: 'utf8',
  });
  return result.status === 0 ? result.stdout.trim() : '';
}

export function findCredentials(env = process.env, keychain = fromKeychain) {
  const issuer = env.WEB_EXT_API_KEY || env.AMO_JWT_ISSUER || keychain(KEYCHAIN_ISSUER);
  const secret = env.WEB_EXT_API_SECRET || env.AMO_JWT_SECRET || keychain(KEYCHAIN_SECRET);
  return { issuer, secret };
}

async function main() {
  const { issuer, secret } = findCredentials();
  if (!issuer || !secret) {
    console.error(`No addons.mozilla.org API credentials found.

Get them at https://addons.mozilla.org/developers/addon/api/key/ (a "JWT issuer"
like user:12345:678 and a "JWT secret"), then either save them in the macOS
Keychain once:

  security add-generic-password -U -a "$USER" -s ${KEYCHAIN_ISSUER} -w
  security add-generic-password -U -a "$USER" -s ${KEYCHAIN_SECRET} -w

or set WEB_EXT_API_KEY and WEB_EXT_API_SECRET for this run.`);
    process.exit(1);
  }

  const { version } = JSON.parse(await readFile(join(root, 'extension', 'manifest.json'), 'utf8'));
  console.log(`Signing version ${version} as unlisted. Mozilla's checks usually take a few minutes.`);

  // The credentials go to web-ext through its environment, not its
  // arguments, so they do not show up in the process list.
  const webExt = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'web-ext.cmd' : 'web-ext');
  const result = spawnSync(
    webExt,
    ['sign', '--source-dir', 'extension', '--artifacts-dir', 'dist', '--channel', 'unlisted'],
    {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, WEB_EXT_API_KEY: issuer, WEB_EXT_API_SECRET: secret },
    },
  );
  if (result.error) {
    console.error(`Could not start web-ext (${result.error.message}). Run npm install first.`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`
Signing did not finish.
- "Unauthorized" or "Unknown JWT": the issuer or secret is wrong, or the key
  was revoked. Make a new pair on the API key page and save it again.
- "already exists": version ${version} was signed before. Each signed version
  must be new, so raise "version" in extension/manifest.json (and
  package.json) and run it again.`);
    process.exit(result.status ?? 1);
  }
  console.log(`\nDone. Open the .xpi in dist/ with Firefox (File > Open File, or drag it onto a window) to install it.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
