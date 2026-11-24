// Emulator shared by the disposable API and browser journeys. No host Docker commands run.
export function dockerFixture() {
  const state = { running: false, remote: false, offline: false, networkInUse: false, cache: true };
  const mutations = [];
  const id = 'a'.repeat(64);
  const network = 'b'.repeat(64);
  const image = 'sha256:' + 'c'.repeat(64);
  const used = 'sha256:' + 'd'.repeat(64);
  const ok = stdout => ({ code: 0, stdout, stderr: '' });
  return { state, mutations, exec(args) {
    const cmd = args[0] === '--context' ? args.slice(2) : args;
    if (cmd[0] === 'context') return ok(cmd[1] === 'show' ? 'desktop-linux' : state.remote ? 'ssh://remote' : 'unix:///fixture.sock');
    if (cmd[0] === 'info') return state.offline ? { code: 1, stdout: '', stderr: 'Docker daemon is not running' } : ok('fixture-engine');
    if (cmd[1] === 'rm' || cmd[1] === 'prune') {
      mutations.push(cmd);
      if (cmd[1] === 'prune') state.cache = false;
      return ok('');
    }
    if (cmd[0] === 'container' && cmd[1] === 'inspect') {
      return ok(cmd.includes('{{.Image}}') ? used : id + (state.networkInUse ? '|test-network=' + network : ''));
    }
    if (cmd[0] === 'container') return ok(cmd.includes('-aq') ? id : id + '|test-worker|' + (state.running ? 'running' : 'exited'));
    if (cmd[0] === 'network') return ok(network + '|test-network');
    if (cmd[0] === 'image') return ok(image + '|50MB\n' + used + '|18MB');
    if (cmd[1] === 'inspect') return ok('Driver: docker\nEndpoint: desktop-linux\n');
    if (cmd[1] === 'du') return ok(state.cache ? 'cache0123456789|true|20MB|regular' : '');
    return { code: 1, stdout: '', stderr: 'Unknown fixture command' };
  } };
}
