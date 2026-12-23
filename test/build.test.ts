import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toViteConfig } from '../src/build';

type AnyConfig = Record<string, any>;

function getBuild(config: ReturnType<typeof toViteConfig>): AnyConfig {
  return config.build as AnyConfig;
}

describe('extension build config', () => {
  it('uses the Node platform and externalizes builtin subpaths', () => {
    const build = getBuild(toViteConfig({ entry: 'extension/index.ts', format: 'esm' }, false));
    assert.equal(build.rolldownOptions.platform, 'node');

    const external = build.rolldownOptions.external as Array<string | RegExp>;
    for (const id of [
      'fs/promises',
      'node:fs/promises',
      'stream/web',
      'node:stream/web',
      'util/types',
      'node:util/types',
      'v8',
      'node:v8',
    ]) {
      assert.ok(external.includes(id), `${id} should be external`);
    }
    assert.ok(external.some(item => item instanceof RegExp && item.source === '^node:'));
  });

  it('uses Node resolve defaults', () => {
    const config = toViteConfig({ entry: 'extension/index.ts', format: 'esm' }, false);
    assert.deepEqual(config.resolve?.conditions, ['module', 'node', 'development|production']);
    assert.deepEqual(config.resolve?.mainFields, ['module', 'jsnext:main', 'jsnext']);

    const builtins = config.resolve?.builtins as Array<string | RegExp>;
    assert.ok(builtins.includes('node:fs/promises'));
    assert.ok(builtins.includes('node:stream/web'));
    assert.ok(builtins.includes('v8'));
    assert.ok(builtins.includes('node:v8'));
  });

  it('preserves regex externals', () => {
    const build = getBuild(toViteConfig({
      entry: 'extension/index.ts',
      format: 'esm',
      external: [/^foo/],
    }, false));
    const external = build.rolldownOptions.external as Array<string | RegExp>;
    assert.ok(external.includes('vscode'));
    assert.ok(external.some(item => item instanceof RegExp && item.source === '^foo'));
  });

  it('combines external functions with builtins', () => {
    const build = getBuild(toViteConfig({
      entry: 'extension/index.ts',
      format: 'esm',
      external: id => id === 'foo',
    }, false));
    const external = build.rolldownOptions.external as (id: string) => boolean;
    assert.equal(external('foo'), true);
    assert.equal(external('vscode'), true);
    assert.equal(external('node:fs'), true);
    assert.equal(external('bar'), false);
  });

  it('applies dev/prod defaults when no build option is provided', () => {
    const dev = getBuild(toViteConfig({ entry: 'extension/index.ts', format: 'esm' }, true));
    const prod = getBuild(toViteConfig({ entry: 'extension/index.ts', format: 'esm' }, false));
    assert.equal(dev.sourcemap, true);
    assert.equal(dev.minify, false);
    assert.equal(prod.sourcemap, false);
    assert.equal(prod.minify, true);
  });

  it('merges watch excludes in serve mode', () => {
    const dev = getBuild(toViteConfig({
      entry: 'extension/index.ts',
      format: 'esm',
      ignoreWatch: ['ignored'],
    }, true));
    assert.deepEqual(dev.watch.exclude, ['.history', '.temp', '.tmp', '.cache', 'dist', 'ignored']);
  });

  it('injects the esm shim only for esm output', () => {
    const esm = getBuild(toViteConfig({ entry: 'extension/index.ts', format: 'esm' }, false));
    assert.match(String(esm.rolldownOptions.output.banner), /__tomjs_fileURLToPath/);

    const cjs = getBuild(toViteConfig({ entry: 'extension/index.ts', format: 'cjs' }, false));
    assert.equal(cjs.rolldownOptions.output, undefined);
  });
});
