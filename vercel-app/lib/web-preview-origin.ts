const vercelHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/;
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Server configuration only. A deployment has a random identifier where the
// branch alias has "git-<branch>". The branch name itself can be truncated.
export function webPreviewOrigin(env: Record<string, string | undefined>) {
  const { VERCEL_URL: deployment, VERCEL_BRANCH_URL: branch, BT_EU_WEB_ORIGIN: allowed } = env;
  if (env.VERCEL !== '1' || env.VERCEL_ENV !== 'preview' || env.BT_EU_MODE !== 'preview' ||
      !deployment || !branch || deployment === branch || !vercelHost.test(deployment) ||
      !vercelHost.test(branch) || allowed !== 'https://' + branch) return null;

  const marker = branch.indexOf('-git-');
  if (marker <= 0) return null;
  const project = branch.slice(0, marker);
  if (!slug.test(project) || !deployment.startsWith(project + '-')) return null;
  const idAndTeam = deployment.slice(project.length + 1, -'.vercel.app'.length);
  if (!/^[a-z0-9]{9}-/.test(idAndTeam)) return null;
  const team = idAndTeam.slice(10);
  const suffix = '-' + team + '.vercel.app';
  if (!slug.test(team) || !branch.endsWith(suffix) || !slug.test(branch.slice(marker + 5, -suffix.length))) return null;

  return { deployment, href: allowed + '/web' };
}

export function onUniqueDeployment(request: Pick<Headers, 'get'>, deployment: string) {
  const forwarded = request.get('x-forwarded-host');
  return request.get('host') === deployment && request.get('x-forwarded-proto') === 'https' &&
    (forwarded === null || forwarded === deployment);
}
