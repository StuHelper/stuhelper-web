import { academicModules } from './academic-modules.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { verifySnapshot } from './sync-contracts.mjs';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'stuhelper-web-academic-'));
try {
  for (const module of academicModules) {
    const source = verifySnapshot(module);
    const contract = `contracts/${module}.openapi.json`;
    const generated = `src/api/${module}.gen.ts`;
    assert.equal(source.version, JSON.parse(fs.readFileSync(contract, 'utf8')).info.version);
    const output = path.join(temp, `${module}.gen.ts`);
    execFileSync('pnpm', ['exec', 'openapi-typescript', contract, '-o', output], { stdio: 'inherit' });
    assert.equal(fs.readFileSync(output, 'utf8'), fs.readFileSync(generated, 'utf8'));
  }
  console.log('PASS: academic source records, digests and generated types');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
