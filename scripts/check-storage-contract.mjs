import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifySnapshot } from './sync-contracts.mjs';

const source = verifySnapshot('storage');
const contract = fs.readFileSync('contracts/storage.openapi.json');
assert.equal(JSON.parse(contract).info.version, source.version);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'stuhelper-web-storage-contract-'));
try {
  const output = path.join(temporary, 'storage.gen.ts');
  execFileSync('pnpm', ['exec', 'openapi-typescript', 'contracts/storage.openapi.json', '-o', output], { stdio: 'inherit' });
  assert.equal(fs.readFileSync(output, 'utf8'), fs.readFileSync('src/api/storage.gen.ts', 'utf8'));
} finally { fs.rmSync(temporary, { recursive: true, force: true }); }
console.log(`PASS: storage contract ${source.revision}`);
