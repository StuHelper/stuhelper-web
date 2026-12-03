import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { verifySnapshot } from './sync-contracts.mjs';

const admin = fs.existsSync('apps/web-antd');
const generated = admin ? 'apps/web-antd/src/api/verification.gen.ts' : 'src/api/verification.gen.ts';
const source = verifySnapshot('verification');
assert.equal(source.version, (fs.readFileSync('contracts/verification.openapi.yaml', 'utf8').match(/\n {2}version: ['"]?([^'"\n]+)/) ?? [])[1]);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'stuhelper-verification-snapshot-'));
try {
  const output = path.join(temporary, 'verification.gen.ts');
  execFileSync('pnpm', ['exec', 'openapi-typescript', path.resolve('contracts/verification.openapi.yaml'), '-o', output], { cwd: admin ? 'scripts/openapi' : '.', stdio: 'inherit' });
  assert.equal(fs.readFileSync(generated, 'utf8'), fs.readFileSync(output, 'utf8'));
} finally { fs.rmSync(temporary, { recursive: true, force: true }); }
console.log('PASS: verification snapshot digest, schema generation and declared source metadata; private-source byte comparison runs in the private integration check');
