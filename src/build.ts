import type { InlineConfig, Plugin } from 'vite';
import type { ExtensionOptions } from './types';
import { builtinModules } from 'node:module';
import { execa } from 'execa';
import colors from 'picocolors';
import { build as viteBuild } from 'vite';
import { PLUGIN_NAME } from './constants';
import { logger } from './logger';

const DEFAULT_IGNORE_WATCH = ['.history', '.temp', '.tmp', '.cache', 'dist'];

/**
 * ESM shim that reproduces the previous tsdown `shims` behavior.
 *
 * `__dirname` / `__filename` do not exist in ESM; they are computed from
 * `import.meta.url` and injected into the bundle via the output banner.
 *
 * The shim is intentionally free of top-level imports/bindings so it can never
 * collide with the bundled code (e.g. `import path from "node:path"`).
 */
const ESM_SHIMS = [
  `import { dirname as __tomjs_dirname } from 'node:path';`,
  `import { fileURLToPath as __tomjs_fileURLToPath } from 'node:url';`,
  `const __dirname = import.meta.dirname ?? __tomjs_dirname(__tomjs_fileURLToPath(import.meta.url));`,
  `const __filename = import.meta.filename ?? __tomjs_fileURLToPath(import.meta.url);`,
  '',
].join('\n');

/** The Vite build watchers created in dev mode, kept alive until exit. */
const watchers: Array<{ close: () => Promise<void> | void }> = [];

type ExternalItem = string | RegExp;

/**
 * Public Node.js built-in modules, including subpaths such as `fs/promises`,
 * `stream/web` and `util/types`. Internal modules (`_http_agent`, `v8/...`,
 * `internal/...`) are skipped. Both `fs` and `node:fs` forms are generated,
 * while modules already prefixed with `node:` are kept as-is.
 */
const NODE_BUILTIN_SPECIFIERS = (() => {
  const modules = builtinModules.filter(
    x => !/^_|^(?:internal|node-inspect|fsevents)(?:\/|$)|^v8\//.test(x),
  );
  return [
    ...new Set(modules.flatMap(m => (m.startsWith('node:') ? [m] : [m, `node:${m}`]))),
  ];
})();

const NODE_BUILTIN_SET = new Set(NODE_BUILTIN_SPECIFIERS);
const NODE_PREFIX_RE = /^node:/;

/**
 * Externalize `vscode`, Node.js built-ins and the user's externals.
 *
 * `vscode` is always external, Node.js built-ins use their real `node:`
 * specifiers (never the browser-external placeholder), and user `RegExp`
 * externals are preserved instead of being stringified.
 */
function getNodeExternal(external: ExtensionOptions['external']) {
  if (typeof external === 'function') {
    return (id: string, parentId?: string, isResolved?: boolean) =>
      id === 'vscode'
      || NODE_BUILTIN_SET.has(id)
      || NODE_PREFIX_RE.test(id)
      || external(id, parentId, isResolved) === true;
  }

  const items = Array.isArray(external) ? external : external ? [external] : [];
  return [
    ...new Set<ExternalItem>([
      ...NODE_BUILTIN_SPECIFIERS,
      NODE_PREFIX_RE,
      'vscode',
      ...items,
    ]),
  ];
}

function arrayable<T>(value: T | T[] | undefined): T[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  return Array.isArray(value) ? value : [value];
}

/**
 * Convert an `ExtensionOptions` into a Vite `InlineConfig` that compiles the
 * consumer's vscode extension with Vite itself (replacing the old tsdown build).
 */
export function toViteConfig(
  opt: ExtensionOptions,
  isServe: boolean,
  plugins: Plugin[] = [],
): InlineConfig {
  const {
    entry,
    format,
    outDir,
    external,
    clean,
    treeshake,
    target,
    sourcemap,
    minify,
    watchFiles: _watchFiles,
    ignoreWatch,
    onSuccess: _onSuccess,
    env,
    logLevel,
    ...rest
  } = opt as unknown as Record<string, any>;

  const isEsm = format !== 'cjs';
  const externalOption = getNodeExternal(external);
  const resolveOptions = rest.resolve ?? {};

  const define: Record<string, string> = {};
  if (env) {
    for (const [key, value] of Object.entries(env)) {
      define[`process.env.${key}`] = JSON.stringify(value);
    }
  }

  return {
    ...rest,
    configFile: false,
    logLevel: logLevel ?? 'silent',
    resolve: {
      ...resolveOptions,
      mainFields: resolveOptions.mainFields ?? ['module', 'jsnext:main', 'jsnext'],
      conditions: [
        ...new Set([
          ...(resolveOptions.conditions ?? ['module', 'node', 'development|production']),
          'node',
        ]),
      ],
      builtins: resolveOptions.builtins ?? [...NODE_BUILTIN_SPECIFIERS, NODE_PREFIX_RE],
    },
    define: {
      ...define,
      ...(rest.define || {}),
    },
    plugins: [
      ...plugins,
      ...(rest.plugins || []),
    ],
    build: {
      outDir: outDir ?? 'dist-extension',
      emptyOutDir: clean ?? true,
      copyPublicDir: false,
      sourcemap: sourcemap ?? isServe,
      minify: minify ?? !isServe,
      target: target ?? (isEsm ? 'node20' : ['es2019', 'node14']),
      lib: {
        entry,
        formats: [isEsm ? 'es' : 'cjs'],
        fileName: () => '[name].js',
      },
      rolldownOptions: {
        platform: 'node',
        external: externalOption,
        treeshake: treeshake ?? !isServe,
        output: isEsm ? { banner: ESM_SHIMS } : undefined,
      },
      watch: isServe
        ? { exclude: [...DEFAULT_IGNORE_WATCH, ...(arrayable(ignoreWatch) ?? [])] }
        : undefined,
    },
  };
}

function closeWatchers() {
  for (const watcher of watchers) {
    try {
      watcher.close();
    }
    catch {
      // ignore close errors during shutdown
    }
  }
}

let hookedProcessExit = false;
function hookProcessExit() {
  if (hookedProcessExit) {
    return;
  }
  hookedProcessExit = true;
  process.once('exit', closeWatchers);
}

/** Compile the consumer's vscode extension in dev (watch) mode. */
export async function runExtensionServe(options: ExtensionOptions, plugins: Plugin[] = []) {
  const { onSuccess: _onSuccess } = options;

  logger.info('extension build start');

  let buildFlag = false;
  const onSuccess = async () => {
    if (_onSuccess) {
      if (typeof _onSuccess === 'string') {
        await execa(_onSuccess);
      }
      else if (typeof _onSuccess === 'function') {
        await _onSuccess(undefined, undefined);
      }
    }

    if (!buildFlag) {
      buildFlag = true;
      logger.info('extension build success');
    }
  };

  const config = toViteConfig(options, true, plugins);
  config.plugins.push({
    name: `${PLUGIN_NAME}:extension`,
    apply: 'build',
    writeBundle() {
      return onSuccess();
    },
  });

  const watcher = await viteBuild(config);
  watchers.push(watcher as { close: () => Promise<void> | void });
  hookProcessExit();
}

/** Compile the consumer's vscode extension for production. */
export async function runExtensionBuild(options: ExtensionOptions, plugins: Plugin[] = []) {
  const { onSuccess: _onSuccess } = options;

  logger.info('extension build start');

  await viteBuild(toViteConfig(options, false, plugins));

  if (_onSuccess) {
    if (typeof _onSuccess === 'string') {
      await execa(_onSuccess);
    }
    else if (typeof _onSuccess === 'function') {
      await _onSuccess(undefined, undefined);
    }
  }

  logger.info(colors.green('extension build success'));
}
