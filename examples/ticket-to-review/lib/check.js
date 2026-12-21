import { execFile } from "node:child_process";

// Keep generated TypeScript out of the Omega server process. No host mounts,
// network, credentials or agent tools inside the short-lived test container.
const runner = `
import { stripTypeScriptTypes } from 'node:module';
const source = Buffer.from('SOURCE_BASE64', 'base64').toString();
const js = stripTypeScriptTypes(source);
const { scoreDeterministic: score } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
const fields = (keys, a, b) => score({type:'fields', fields:keys}, a, b).value;
const values = {enabled:false, amount:0, note:'', data:null};
console.log(JSON.stringify({
  missing: fields(['user.email'], {}, {}),
  nested: fields(['user.name'], {user:{}}, {user:{}}),
  partial: fields(['id','name'], {id:1}, {id:1}),
  falsy: fields(Object.keys(values), values, values),
  unequal: fields(['id'], {id:1}, {id:2}),
  exact: score({type:'exact'}, {ok:true}, {ok:true}).value
}));
`;

export function check(source, signal) {
  const args = [
    'run', '--rm', '-i', '--pull=never', '--network=none', '--read-only',
    '--user=node', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--memory=192m', '--cpus=1', '--pids-limit=32',
    'node:24-alpine', 'timeout', '8', 'node', '--input-type=module'
  ];
  return new Promise((resolve, reject) => {
    const proc = execFile('docker', args, {signal, timeout: 25000, maxBuffer: 32768}, (error, stdout, stderr) => {
      if (error) return reject(new Error((stderr || error.message).slice(0, 1200)));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Invalid output from the test container')); }
    });
    proc.stdin.on('error', reject);
    proc.stdin.end(runner.replace('SOURCE_BASE64', Buffer.from(source).toString('base64')));
  });
}
