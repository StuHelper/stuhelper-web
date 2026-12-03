import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifySnapshot } from './sync-contracts.mjs';

const source = verifySnapshot('contribution');
const contract = fs.readFileSync('contracts/contribution.openapi.json');
assert.equal(JSON.parse(contract).info.version, source.version);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'stuhelper-web-contribution-contract-'));
try {
  const output = path.join(temporary, 'contribution.gen.ts');
  execFileSync('pnpm', ['exec', 'openapi-typescript', 'contracts/contribution.openapi.json', '-o', output], { stdio: 'inherit' });
  assert.equal(fs.readFileSync(output, 'utf8'), fs.readFileSync('src/api/contribution.gen.ts', 'utf8'));
} finally { fs.rmSync(temporary, { recursive: true, force: true }); }
console.log(`PASS: contribution contract ${source.revision}`);
