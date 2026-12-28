#!/usr/bin/env node
/**
 * Makes the Ed25519 key that signs watch receipts, once, and keeps it on this computer.
 *
 *   node scripts/watch-key.mjs [file]
 *
 * Default file: ~/.config/dap-bellwether/watch-signing-key.json, mode 600. An existing key is never
 * replaced, because every receipt already signed verifies only against it. Prints the file's path and
 * nothing else on standard output; the key itself is never shown. Keep a copy in the password manager.
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const file = resolve(process.argv[2] || join(homedir(), '.config', 'dap-bellwether', 'watch-signing-key.json'));
if (existsSync(file)) {
  console.error('A signing key is already there. Keeping it.');
} else {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const { kty, crv, x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  writeFileSync(file, JSON.stringify({ kty, crv, x, d }), { mode: 0o600, flag: 'wx' });
  console.error('Made a new signing key.');
}
chmodSync(file, 0o600);
console.log(file);
