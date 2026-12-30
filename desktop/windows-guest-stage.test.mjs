import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { stageWindowsGuestHost } from './windows-guest-stage.mjs';
import { createGuestRpc } from './windows-guest-rpc.mjs';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
test('guest Host staging verifies the transferred v2 archive closure, cache reuse, tamper rejection, and retired v1 rejection', async context => {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'opl-stage-test-'));
 context.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const source=path.join(root,'source'),archiveSrc=path.join(root,'archive-src'),cache=path.join(root,'cache');
 fs.mkdirSync(source,{recursive:true});
 fs.mkdirSync(path.join(archiveSrc,'desktop'),{recursive:true});
 const entry='desktop/windows-guest-host.mjs';fs.writeFileSync(path.join(archiveSrc,entry),'export const fixture = true;');
 assert.equal(spawnSync('tar',['-czf',path.join(source,'guest-host.tar.gz'),entry],{cwd:archiveSrc,env:{...process.env,COPYFILE_DISABLE:'1'}}).status,0);
 const archiveFiles=[{path:entry,sha256:sha(fs.readFileSync(path.join(archiveSrc,entry)))}];
 const files=[{path:'guest-host.tar.gz',sha256:sha(fs.readFileSync(path.join(source,'guest-host.tar.gz')))}];
 const manifest=JSON.stringify({schema:'opl_studio_windows_guest_host.v2',entry,files,archive_files:archiveFiles});fs.writeFileSync(path.join(source,'manifest.json'),manifest);
 const digest=sha(manifest),first=await stageWindowsGuestHost(source,digest,cache);
 assert.equal(first.reused,false);assert.equal((await stageWindowsGuestHost(source,digest,cache)).reused,true);
 fs.writeFileSync(first.entry,'tampered');await assert.rejects(stageWindowsGuestHost(source,digest,cache),/byte mismatch/);
 fs.rmSync(cache,{recursive:true});fs.appendFileSync(path.join(source,'guest-host.tar.gz'),'tampered');await assert.rejects(stageWindowsGuestHost(source,digest,cache),/archive digest mismatch/);
 await assert.rejects(stageWindowsGuestHost(source,'0'.repeat(64),cache),/manifest digest mismatch/);
 const retired=JSON.stringify({schema:'opl_studio_windows_guest_host.v1',entry,files});
 fs.writeFileSync(path.join(source,'manifest.json'),retired);
 await assert.rejects(stageWindowsGuestHost(source,sha(retired),cache),/Invalid guest Host staging manifest/);
});
test('guest Host v2 staging validates archive_files without requiring unpacked node_modules on NTFS', async context => {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'opl-stage-v2-test-'));
 context.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const source=path.join(root,'source'),archiveSrc=path.join(root,'archive-src'),cache=path.join(root,'cache');
 fs.mkdirSync(path.join(source,'desktop'),{recursive:true});
 fs.mkdirSync(path.join(archiveSrc,'desktop'),{recursive:true});
 fs.mkdirSync(path.join(archiveSrc,'node_modules/pkg'),{recursive:true});
 const entry='desktop/windows-guest-host.mjs',dep='node_modules/pkg/index.js';
 fs.writeFileSync(path.join(archiveSrc,entry),'export const fixture = true;');
 fs.writeFileSync(path.join(archiveSrc,dep),'export const dep = 1;');
 assert.equal(spawnSync('tar',['-czf',path.join(source,'guest-host.tar.gz'),entry,dep],{cwd:archiveSrc,env:{...process.env,COPYFILE_DISABLE:'1'}}).status,0);
 const archiveFiles=[entry,dep].map(name=>({path:name,sha256:sha(fs.readFileSync(path.join(archiveSrc,name)))})).sort((a,b)=>a.path.localeCompare(b.path));
 const files=[{path:'guest-host.tar.gz',sha256:sha(fs.readFileSync(path.join(source,'guest-host.tar.gz')))}];
 const manifest=JSON.stringify({schema:'opl_studio_windows_guest_host.v2',entry,files,archive_files:archiveFiles});
 fs.writeFileSync(path.join(source,'manifest.json'),manifest);
 const digest=sha(manifest);
 const callers=await Promise.all([stageWindowsGuestHost(source,digest,cache), stageWindowsGuestHost(source,digest,cache)]);
 assert.deepEqual(callers.map(staged=>staged.reused).sort(),[false,true]);
 assert.equal(fs.existsSync(path.join(cache,digest,'opl-wsl-host',dep)),true);
 assert.equal((await stageWindowsGuestHost(source,digest,cache)).reused,true);
});
test('staging rejects unlisted entries and nonregular files before extracting',
  { skip: process.platform === 'win32' }, async context => {
    const source = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-tar-guard-'));
    context.after(() => fs.rmSync(source, { recursive: true, force: true }));
    const entry = 'desktop/windows-guest-host.mjs';
    const cache = path.join(source, 'cache');
    const archive = 'guest-host.tar.gz';
    fs.mkdirSync(path.join(source, 'desktop'));
    fs.symlinkSync('missing', path.join(source, entry));
    const tar = spawnSync('tar', ['-czf', archive, entry], {
      cwd: source, timeout: 5000, env: { ...process.env, COPYFILE_DISABLE: '1' }
    });
    assert.equal(tar.status, 0);
    for (const [listed, reason] of [['desktop/unlisted.mjs', /inventory mismatch/], [entry, /nonregular/]]) {
      const manifest = JSON.stringify({
        schema: 'opl_studio_windows_guest_host.v2', entry,
        files: [{ path: archive, sha256: sha(fs.readFileSync(path.join(source, archive))) }],
        archive_files: [{ path: listed, sha256: sha('fixture') }]
      });
      fs.writeFileSync(path.join(source, 'manifest.json'), manifest);
      await assert.rejects(stageWindowsGuestHost(source, sha(manifest), cache), reason);
      assert.equal(fs.existsSync(cache), false);
    }
  });
test('staging times out the tar process group, cleans partial extraction, and permits retry',
  { skip: process.platform === 'win32', timeout: 15_000 }, async context => {
    const source = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-tar-timeout-'));
    context.after(() => fs.rmSync(source, { recursive: true, force: true }));
    const cache = path.join(source, 'cache');
    const entry = 'desktop/windows-guest-host.mjs';
    fs.mkdirSync(path.join(source, 'desktop'));
    fs.writeFileSync(path.join(source, entry), 'fixture');
    const archive = 'guest-host.tar.gz';
    const tar = spawnSync('tar', ['-czf', archive, entry], {
      cwd: source, timeout: 5000, env: { ...process.env, COPYFILE_DISABLE: '1' }
    });
    assert.equal(tar.status, 0);
    const manifest = JSON.stringify({
      schema: 'opl_studio_windows_guest_host.v2', entry,
      files: [{ path: archive, sha256: sha(fs.readFileSync(path.join(source, archive))) }],
      archive_files: [{ path: entry, sha256: sha('fixture') }]
    });
    fs.writeFileSync(path.join(source, 'manifest.json'), manifest);
    const digest = sha(manifest);
    const tarCommand = path.join(source, 'slow-tar');
    // A helper inherits the pipes and ignores TERM after the leader exits.
    fs.writeFileSync(tarCommand, `#!/bin/sh
if [ "$1" != "-xzf" ]; then exec tar "$@"; fi
dd if=/dev/zero bs=1024 count=256 >&2 2>/dev/null
trap '' TERM
sleep 10 &
echo "$!" > "$0.pid"
trap 'exit 0' TERM
wait
`, { mode: 0o700 });
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 10);
    context.after(() => clearInterval(timer));
    await assert.rejects(stageWindowsGuestHost(source, digest, cache, { tarCommand, timeoutMs: 1000 }),
      /extraction timed out/);
    assert.ok(ticks > 1);
    const pid = Number(fs.readFileSync(tarCommand + '.pid', 'utf8'));
    assert.ok(pid > 0);
    // A minimal Linux init may not reap an orphan immediately.
    const state = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 });
    assert.ifError(state.error);
    assert.match(state.stdout.trim(), /^(Z.*)?$/);
    assert.deepEqual(fs.readdirSync(path.join(cache, digest)), []);
    assert.equal((await stageWindowsGuestHost(source, digest, cache)).reused, false);
  });
test('guest shutdown discards late Codex events and rejects new requests', async () => {
 const input=new PassThrough(),output=new PassThrough();let written='';output.on('data',b=>written+=b);
 const rpc=createGuestRpc({input,output,onRequest:async()=>({})});rpc.close();
 assert.doesNotThrow(()=>rpc.emit({method:'host/availability',params:{available:false}}));
 assert.equal(written,'');await assert.rejects(rpc.request('invoke'),{code:'guest_host_closed'});
});
test('guest Host staging natively extracts guest-host.tar.zst compressed with zstd -19 --long=27', async context => {
 const zlib = await import('node:zlib');
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-stage-zst-test-'));
 context.after(() => fs.rmSync(root, { recursive: true, force: true }));
 const source = path.join(root, 'source');
 const archiveSrc = path.join(root, 'archive-src');
 const cache = path.join(root, 'cache');
 fs.mkdirSync(source, { recursive: true });
 fs.mkdirSync(path.join(archiveSrc, 'desktop'), { recursive: true });
 fs.mkdirSync(path.join(archiveSrc, 'node_modules/pkg'), { recursive: true });
 const entry = 'desktop/windows-guest-host.mjs';
 const dep = 'node_modules/pkg/index.js';
 fs.writeFileSync(path.join(archiveSrc, entry), 'export const zstdHost = true;\n');
 fs.writeFileSync(path.join(archiveSrc, dep), 'export const zstdDep = 42;\n');
 const rawTar = path.join(root, 'guest-host.tar');
 assert.equal(spawnSync('tar', ['-cf', rawTar, entry, dep], {
   cwd: archiveSrc,
   env: { ...process.env, COPYFILE_DISABLE: '1' },
 }).status, 0);
 const zstBytes = zlib.zstdCompressSync(fs.readFileSync(rawTar), {
   params: {
     [zlib.constants.ZSTD_c_compressionLevel]: 19,
     [zlib.constants.ZSTD_c_windowLog]: 27,
   },
 });
 fs.writeFileSync(path.join(source, 'guest-host.tar.zst'), zstBytes);
 const archiveFiles = [entry, dep]
   .map(name => ({ path: name, sha256: sha(fs.readFileSync(path.join(archiveSrc, name))) }))
   .sort((a, b) => a.path.localeCompare(b.path));
 const files = [{ path: 'guest-host.tar.zst', sha256: sha(zstBytes) }];
 const manifest = JSON.stringify({
   schema: 'opl_studio_windows_guest_host.v2',
   entry,
   files,
   archive_files: archiveFiles,
 });
 fs.writeFileSync(path.join(source, 'manifest.json'), manifest);
 const digest = sha(manifest);
 const first = await stageWindowsGuestHost(source, digest, cache);
 assert.equal(first.reused, false);
 assert.equal(fs.readFileSync(first.entry, 'utf8'), 'export const zstdHost = true;\n');
 assert.equal((await stageWindowsGuestHost(source, digest, cache)).reused, true);
});
