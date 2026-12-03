import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifySnapshot } from './sync-contracts.mjs';

const contractPath = 'contracts/legal.openapi.json';
const sdkPath = 'src/api/legal.gen.ts';
const source = verifySnapshot('legal');
const sdk = fs.readFileSync(sdkPath);
assert.equal(source.version, JSON.parse(fs.readFileSync(contractPath, 'utf8')).info.version);

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'stuhelper-legal-contract-'));
try {
  const output = path.join(temporary, 'legal.gen.ts');
  execFileSync('pnpm', ['exec', 'openapi-typescript', contractPath, '-o', output], { stdio: 'inherit' });
  assert(fs.readFileSync(output).equals(sdk), 'Legal SDK differs from the generated contract types');
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
console.log('PASS: legal snapshot source record, digests and generated types');
