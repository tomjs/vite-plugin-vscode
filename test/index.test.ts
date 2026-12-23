import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { mergeConfig } from 'vite';
import { useVSCodePlugin } from '../src/index';

type AnyConfig = Record<string, any>;

const originalCwd = process.cwd();
let fixtureDir: string;

before(() => {
  // `useVSCodePlugin` reads `package.json` from the current working directory,
  // so run these tests in a minimal extension-like fixture.
  fixtureDir = mkdtempSync(join(tmpdir(), 'vite-plugin-vscode-'));
  writeFileSync(
    join(fixtureDir, 'package.json'),
    JSON.stringify({ name: 'fixture', main: 'dist/extension/index.js' }),
  );
  process.chdir(fixtureDir);
});

after(() => {
  process.chdir(originalCwd);
  rmSync(fixtureDir, { recursive: true, force: true });
});

function runConfigHook(
  config: AnyConfig,
  meta: AnyConfig = { rolldownVersion: '1.2.6' },
): AnyConfig {
  const plugins = useVSCodePlugin() as any[];
  const serve = plugins.find(plugin => plugin?.apply === 'serve');
  assert.ok(serve, 'serve plugin should be returned');
  return serve.config.call({ meta }, config);
}

describe('webview build config', () => {
  it('does not duplicate output entries when merging defaults', () => {
    const raw: AnyConfig = {
      build: {
        rolldownOptions: {
          input: ['index.html'],
          output: [{ format: 'es' }, { format: 'cjs' }],
        },
      },
    };

    const result = runConfigHook(raw);
    const merged = mergeConfig(raw, result) as AnyConfig;

    assert.equal(merged.build.rolldownOptions.output.length, 2);
    for (const output of merged.build.rolldownOptions.output) {
      assert.equal(output.codeSplitting, false);
    }
  });

  it('merges single-chunk defaults into an object output', () => {
    const raw: AnyConfig = {
      build: {
        rolldownOptions: {
          input: 'index.html',
          output: { entryFileNames: 'assets/[name].js' },
        },
      },
    };

    const result = runConfigHook(raw);
    const merged = mergeConfig(raw, result) as AnyConfig;

    assert.deepEqual(merged.build.rolldownOptions.output, {
      entryFileNames: 'assets/[name].js',
      codeSplitting: false,
    });
  });

  it('keeps multi-page output untouched', () => {
    const raw: AnyConfig = {
      build: {
        rolldownOptions: {
          input: ['index.html', 'index2.html'],
          output: { entryFileNames: 'assets/[name].js' },
        },
      },
    };

    const result = runConfigHook(raw);
    const merged = mergeConfig(raw, result) as AnyConfig;

    assert.deepEqual(merged.build.rolldownOptions.output, { entryFileNames: 'assets/[name].js' });
  });

  it('applies single-chunk defaults to rollupOptions when rolldown is unavailable', () => {
    const raw: AnyConfig = {
      build: {
        rollupOptions: {
          input: ['index.html'],
          output: [{ format: 'es' }, { format: 'cjs' }],
        },
      },
    };

    const result = runConfigHook(raw, {});
    const merged = mergeConfig(raw, result) as AnyConfig;

    assert.equal(merged.build.rollupOptions.output.length, 2);
    for (const output of merged.build.rollupOptions.output) {
      assert.equal(output.inlineDynamicImports, true);
    }
  });
});
