/// <reference types="node" />
// The Release workflow's scripts, run for real against a throwaway repository and its own
// "origin". `gh`, `pnpm` and `security` are stand-ins that log their calls, and the manifest
// writer a stub, so nothing here reaches GitHub or the keychain.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPTS = fileURLToPath(new URL('../../src-tauri/scripts/', import.meta.url));
const VERSION = '0.1.0-alpha.9';

let dir: string;
let repo: string;
let origin: string;
let env: NodeJS.ProcessEnv;

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

function write(path: string, text: string) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

function commit(message: string): string {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message);
  git(repo, 'push', '-q', 'origin', 'HEAD:main');
  return git(repo, 'rev-parse', 'HEAD');
}

const manifestOnOrigin = () => JSON.parse(git(origin, 'show', 'main:updates/latest.json')) as { version: string };

function run(script: string, ...args: string[]) {
  return spawnSync('sh', [join(repo, 'app/src-tauri/scripts', script), ...args], { cwd: repo, env, encoding: 'utf8' });
}

const ghCalls = () => readFileSync(join(dir, 'gh.log'), 'utf8').split('\n').filter(Boolean);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'airboss-release-'));
  repo = join(dir, 'repo');
  origin = join(dir, 'origin.git');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  // `release view` finds a release only after `release create` has run.
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh
echo "$*" >> "${dir}/gh.log"
case "$1 $2" in
  "release view") [ -f "${dir}/released" ] || exit 1 ;;
  "release create") : > "${dir}/released" ;;
esac
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  writeFileSync(join(dir, 'gh.log'), '');
  env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: dir,
    TMPDIR: process.env.TMPDIR,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Release',
    GIT_AUTHOR_EMAIL: 'release@example.invalid',
    GIT_COMMITTER_NAME: 'Release',
    GIT_COMMITTER_EMAIL: 'release@example.invalid',
  };
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env });
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env });
  git(repo, 'remote', 'add', 'origin', origin);
  mkdirSync(join(repo, 'app/src-tauri/scripts'), { recursive: true });
  for (const script of ['publish-release.sh', 'publish-update.sh']) {
    copyFileSync(join(SCRIPTS, script), join(repo, 'app/src-tauri/scripts', script));
  }
  copyFileSync(join(SCRIPTS, 'update-manifest.mjs'), join(repo, 'app/src-tauri/scripts/update-manifest.mjs'));
  write(
    'CHANGELOG.md',
    `# Changelog\n\n## [${VERSION}] - 2026-11-30\n\n- The new thing.\n\n## [0.1.0-alpha.8] - 2026-11-29\n\n- An old thing.\n`,
  );
  write('updates/latest.json', '{ "version": "0.1.0-alpha.8" }\n');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('publish-release.sh', () => {
  let assets: string;
  const names = [
    `Airboss_${VERSION}_aarch64.dmg`,
    `Airboss_${VERSION}_aarch64.dmg.sha256`,
    `Airboss_${VERSION}_aarch64.app.tar.gz`,
    `Airboss_${VERSION}_aarch64.app.tar.gz.sig`,
  ];

  beforeEach(() => {
    assets = join(dir, 'assets');
    mkdirSync(assets);
    for (const name of names) writeFileSync(join(assets, name), name);
  });

  it('tags the commit, then publishes the pre-release only once its four files are up', () => {
    const head = commit('Release');
    const out = run('publish-release.sh', VERSION, assets);
    expect(out.status, out.stderr).toBe(0);
    expect(git(origin, 'rev-parse', `v${VERSION}^{commit}`)).toBe(head);
    expect(git(origin, 'cat-file', '-t', `v${VERSION}`)).toBe('tag'); // annotated
    const calls = ghCalls().filter((c) => !c.startsWith('release view'));
    expect(calls).toHaveLength(3);
    expect(calls[0]).toMatch(new RegExp(`^release create v${VERSION} .*--draft`));
    expect(calls[0]).toContain('--verify-tag');
    expect(calls[0]).toContain('--prerelease=true');
    expect(calls[0]).toContain(`--title Airboss ${VERSION}`);
    for (const name of names) expect(calls[1]).toContain(name);
    expect(calls[2]).toBe(`release edit v${VERSION} --draft=false`);
  });

  it('finishes a release that stopped half-way', () => {
    commit('Release');
    expect(run('publish-release.sh', VERSION, assets).status).toBe(0);
    writeFileSync(join(dir, 'gh.log'), '');
    const again = run('publish-release.sh', VERSION, assets);
    expect(again.status, again.stderr).toBe(0);
    expect(ghCalls().some((c) => c.startsWith('release create'))).toBe(false);
    expect(ghCalls().some((c) => c.startsWith('release upload'))).toBe(true);
  });

  it('refuses when the tag is already on another commit', () => {
    commit('Release');
    git(repo, 'tag', '-a', `v${VERSION}`, '-m', VERSION);
    git(repo, 'push', '-q', 'origin', `v${VERSION}`);
    git(repo, 'tag', '-d', `v${VERSION}`);
    write('later.txt', 'later');
    commit('Later');
    const out = run('publish-release.sh', VERSION, assets);
    expect(out.status).not.toBe(0);
    expect(out.stderr).toContain('another commit');
    expect(ghCalls()).toEqual([]);
  });

  it('refuses before tagging when a file is missing', () => {
    commit('Release');
    rmSync(join(assets, names[3]!));
    const out = run('publish-release.sh', VERSION, assets);
    expect(out.status).not.toBe(0);
    expect(out.stderr).toContain(names[3]);
    expect(git(origin, 'tag')).toBe('');
  });
});

describe('publish-update.sh', () => {
  // Stands in for the real writer, which downloads the published archive.
  beforeEach(() => {
    write(
      'app/src-tauri/scripts/update-manifest.mjs',
      `import { writeFileSync } from 'node:fs';
writeFileSync(new URL('../../../updates/latest.json', import.meta.url), JSON.stringify({ version: process.argv[2] }) + '\\n');
`,
    );
  });

  it('commits the manifest on top of whatever main is now, leaving the checkout alone', () => {
    const released = commit('Release');
    write('later.txt', 'later');
    const later = commit('Landed while the build ran');
    git(repo, 'checkout', '-q', released);
    const out = run('publish-update.sh', VERSION, released);
    expect(out.status, out.stderr).toBe(0);
    expect(manifestOnOrigin().version).toBe(VERSION);
    expect(git(origin, 'rev-parse', 'main^')).toBe(later);
    expect(git(origin, 'log', '-1', '--format=%s', 'main')).toBe(
      `Publish ${VERSION} to installed apps (updates/latest.json)`,
    );
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(released);
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  });

  it('does nothing when the version is already published', () => {
    write('updates/latest.json', `{ "version": "${VERSION}" }\n`);
    const released = commit('Release');
    const out = run('publish-update.sh', VERSION, released);
    expect(out.status, out.stderr).toBe(0);
    expect(git(origin, 'rev-parse', 'main')).toBe(released);
  });

  it('never replaces a newer release with an older one', () => {
    const old = commit('Release the older one');
    write('updates/latest.json', '{ "version": "0.1.0-alpha.10" }\n');
    const newer = commit('Publish the newer one');
    git(repo, 'tag', '-a', 'v0.1.0-alpha.10', '-m', '0.1.0-alpha.10');
    git(repo, 'push', '-q', 'origin', 'v0.1.0-alpha.10');
    const out = run('publish-update.sh', VERSION, old);
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout).toContain('newer');
    expect(git(origin, 'rev-parse', 'main')).toBe(newer);
  });
});

describe('release-build.sh', () => {
  beforeEach(() => {
    copyFileSync(join(SCRIPTS, 'release-build.sh'), join(repo, 'app/src-tauri/scripts/release-build.sh'));
    write('app/package.json', `{ "version": "${VERSION}" }\n`);
    writeFileSync(join(dir, 'updater.key'), 'not a real key');
    // `pnpm bundle` stops the script here: what matters is what it was handed.
    writeFileSync(
      join(dir, 'bin/pnpm'),
      `#!/bin/sh
echo "$TAURI_SIGNING_PRIVATE_KEY|$TAURI_SIGNING_PRIVATE_KEY_PASSWORD|\${AIRBOSS_UPDATER_KEY_PASSWORD-unset}" > "${dir}/pnpm.log"
exit 7
`,
    );
    writeFileSync(join(dir, 'bin/security'), `#!/bin/sh\necho called >> "${dir}/security.log"\necho from-keychain\n`);
    for (const tool of ['pnpm', 'security']) chmodSync(join(dir, 'bin', tool), 0o755);
    env.AIRBOSS_UPDATER_KEY = join(dir, 'updater.key');
  });

  const handedToBundle = () => readFileSync(join(dir, 'pnpm.log'), 'utf8').trim();

  it('takes the key’s password from the environment, as on a build runner, without the keychain', () => {
    env.AIRBOSS_UPDATER_KEY_PASSWORD = 'from-env';
    expect(run('release-build.sh').status).toBe(7);
    expect(handedToBundle()).toBe(`${env.AIRBOSS_UPDATER_KEY}|from-env|unset`);
    expect(existsSync(join(dir, 'security.log'))).toBe(false);
  });

  it('reads it from the login keychain otherwise', () => {
    expect(run('release-build.sh').status).toBe(7);
    expect(handedToBundle()).toBe(`${env.AIRBOSS_UPDATER_KEY}|from-keychain|unset`);
  });
});
