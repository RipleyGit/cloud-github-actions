import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyHost, isSshAliasCandidate, parseRemoteUrl } from '../src/shared/remote';

const ok = (host: string, owner = 'owner', repo = 'repo') => ({ host, owner, repo });

test('parseRemoteUrl: 常见的 GitHub remote 写法', () => {
  const cases: Array<[string, ReturnType<typeof ok>]> = [
    ['https://github.com/owner/repo.git', ok('github.com')],
    ['https://github.com/owner/repo', ok('github.com')],
    ['https://github.com/owner/repo/', ok('github.com')],
    ['https://GitHub.com/owner/repo.git', ok('github.com')],
    ['https://user:xxxx@github.com/owner/repo.git', ok('github.com')],
    ['git@github.com:owner/repo.git', ok('github.com')],
    ['git@github.com:owner/repo', ok('github.com')],
    ['ssh://git@github.com/owner/repo.git', ok('github.com')],
    ['ssh://git@github.com:22/owner/repo.git', ok('github.com')],
    ['git://github.com/owner/repo.git', ok('github.com')],
    ['git@ghe.mycorp.com:team/service.git', ok('ghe.mycorp.com', 'team', 'service')],
    ['gh:owner/repo.git', ok('gh')],
    ['  https://github.com/my-org/my.repo_name.git  ', ok('github.com', 'my-org', 'my.repo_name')],
  ];
  for (const [url, expected] of cases) {
    assert.deepEqual(parseRemoteUrl(url), expected, url);
  }
});

test('parseRemoteUrl: 无法解析的输入返回 null', () => {
  for (const url of [
    '',
    '/Users/me/repos/project',
    '../other-repo',
    'C:\\repos\\project',
    'file:///tmp/repo.git',
    'https://github.com/owner',
    'https://gitlab.com/group/subgroup/repo.git',
    'https://github.com/-bad/repo',
    'https://github.com/owner/..',
  ]) {
    assert.equal(parseRemoteUrl(url), null, url);
  }
});

test('classifyHost: 主机分类与 API 地址', () => {
  assert.deepEqual(classifyHost('github.com'), {
    kind: 'github', apiBase: 'https://api.github.com', webBase: 'https://github.com',
  });
  assert.deepEqual(classifyHost('octocorp.ghe.com'), {
    kind: 'ghe-cloud', apiBase: 'https://api.octocorp.ghe.com', webBase: 'https://octocorp.ghe.com',
  });
  assert.equal(classifyHost('gitlab.com').kind, 'unsupported');
  assert.equal(classifyHost('gitee.com').kind, 'unsupported');
  assert.equal(classifyHost('gitlab.mycorp.com').kind, 'unsupported');
  assert.deepEqual(classifyHost('ghe.mycorp.com'), {
    kind: 'enterprise-candidate', apiBase: 'https://ghe.mycorp.com/api/v3', webBase: 'https://ghe.mycorp.com',
  });
});

test('isSshAliasCandidate: 只有不含点的合法主机名才算别名', () => {
  assert.equal(isSshAliasCandidate('gh'), true);
  assert.equal(isSshAliasCandidate('work_github'), true);
  assert.equal(isSshAliasCandidate('github.com'), false);
  assert.equal(isSshAliasCandidate('localhost'), false);
  assert.equal(isSshAliasCandidate('-oProxyCommand=x'), false);
});
