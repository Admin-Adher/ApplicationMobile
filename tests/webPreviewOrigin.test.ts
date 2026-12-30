import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { it, vi } from 'vitest';
import * as origin from '../vercel-app/lib/web-preview-origin';

const deployment = 'sample-app-a1b2c3d4e-sample-team-lab.vercel.app';
const branch = 'sample-app-git-fix-drawings-sample-team-lab.vercel.app';
const preview = {
  VERCEL: '1', VERCEL_ENV: 'preview', BT_EU_MODE: 'preview', VERCEL_URL: deployment,
  VERCEL_BRANCH_URL: branch, BT_EU_WEB_ORIGIN: 'https://' + branch,
};
const request = { host: deployment, 'x-forwarded-proto': 'https' };

it('only admits the precise HTTPS branch origin for this Vercel preview', () => {
  assert.deepEqual(origin.webPreviewOrigin(preview), { deployment, href: 'https://' + branch + '/web' });
  for (const change of [
    { VERCEL: undefined }, { VERCEL_ENV: 'production' }, { VERCEL_ENV: 'development' },
    { BT_EU_MODE: 'active' }, { BT_EU_MODE: undefined }, { BT_EU_WEB_ORIGIN: undefined },
    { BT_EU_WEB_ORIGIN: 'http://' + branch }, { BT_EU_WEB_ORIGIN: 'https://' + deployment },
    { VERCEL_BRANCH_URL: undefined }, { VERCEL_URL: undefined }, { VERCEL_URL: branch },
    { VERCEL_URL: deployment.replace('a1b2c3d4e', 'git') }, { VERCEL_URL: deployment + ':443' },
    { VERCEL_URL: deployment.replace('sample-app-', 'sample-app2-') },
  ]) assert.equal(origin.webPreviewOrigin({ ...preview, ...change }), null);
  for (const path of ['/', '/web', ':443', '?session=test', '#fragment', '@other.invalid']) {
    assert.equal(origin.webPreviewOrigin({ ...preview, BT_EU_WEB_ORIGIN: 'https://' + branch + path }), null);
  }
});

it('rejects malformed or unrelated targets even when both origin variables agree', () => {
  for (const target of [
    branch.replace('sample-app-', 'another-app-'), branch.replace('sample-team-', 'another-team-'),
    branch.replace('-git-', '-'), branch.replace('fix-drawings', ''), 'sub.' + branch, branch.toUpperCase(),
    branch + '.invalid', branch + '/web', branch + ':443', branch + '?query', branch + '#fragment',
    branch + '@other.invalid', 'https://' + branch, branch.replace('fix', 'x'.repeat(64)),
  ]) {
    assert.equal(origin.webPreviewOrigin({
      ...preview, VERCEL_BRANCH_URL: target, BT_EU_WEB_ORIGIN: 'https://' + target,
    }), null);
  }
});

it('requires the unique HTTPS Host and rejects conflicting forwarded headers and aliases', () => {
  assert.ok(origin.onUniqueDeployment(new Headers(request), deployment));
  assert.ok(origin.onUniqueDeployment(new Headers({ ...request, 'x-forwarded-host': deployment }), deployment));
  const rejected: Record<string, string>[] = [
    { host: branch }, { host: 'alias.invalid' }, { host: deployment + ':443' }, { host: deployment + '.invalid' },
    { 'x-forwarded-host': branch }, { 'x-forwarded-host': deployment + ', other.invalid' },
    { host: 'alias.invalid', 'x-forwarded-host': deployment }, { 'x-forwarded-proto': 'http' },
  ];
  for (const change of rejected) {
    assert.equal(origin.onUniqueDeployment(new Headers({ ...request, ...change }), deployment), false);
  }
});

// Exercise the actual async layout without depending on a running Next server.
const load = createRequire(resolve('package.json'));
const { renderToStaticMarkup } = load('react-dom/server');
const layout = transpileModule(readFileSync('vercel-app/app/web/layout.tsx', 'utf8'), {
  fileName: 'layout.tsx',
  compilerOptions: { jsx: JsxEmit.React, target: ScriptTarget.ES2022, module: ModuleKind.CommonJS },
}).outputText;
async function render(env: typeof preview, host: string) {
  const headers = vi.fn(async () => new Headers({
    ...request, host, referer: 'https://fixture.invalid/?secret=fixture#fragment',
    'x-forwarded-uri': '/web?code=fixture#fragment', authorization: 'Bearer fixture',
  }));
  const component = runInNewContext(layout + '\nexports.default', {
    exports: {}, process: { env }, React: load('react'),
    require: (id: string) => {
      if (id === 'next/headers') return { headers };
      assert.equal(id, '../../lib/web-preview-origin');
      return origin;
    },
  });
  const result = await component({ children: 'workspace' });
  return { html: renderToStaticMarkup(result), reads: headers.mock.calls.length };
}

it('renders a single manual link without mounting the app or forwarding credentials', async () => {
  const { html } = await render(preview, deployment);
  assert.deepEqual(html.match(/href="[^"]*"/g), ['href="https://' + branch + '/web"']);
  assert.match(html, /referrerPolicy="no-referrer"/i);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /workspace|fixture|fragment|[?]|<script|http-equiv/i);
  for (const alias of [branch, 'alias.invalid']) assert.equal((await render(preview, alias)).html, 'workspace');
  assert.deepEqual(await render({ ...preview, VERCEL_ENV: 'production' }, deployment), { html: 'workspace', reads: 0 });
  assert.deepEqual(await render({ ...preview, BT_EU_MODE: 'active' }, deployment), { html: 'workspace', reads: 0 });
});
