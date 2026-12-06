/** Local Docker acceptance only; no production credentials, model calls or public ports. */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const suffix = randomUUID().slice(0, 8),
  network = "forma-parser-verify-" + suffix,
  container = network + "-service";
const image =
  process.env.PARSER_VERIFY_IMAGE || "forma-local-verification:latest";
const token = "test-only-parser-secret-" + randomUUID();
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    timeout: 180000,
    maxBuffer: 4 * 1024 * 1024,
  });
let net = false,
  service = false;
try {
  docker("network", "create", "--internal", network);
  net = true;
  docker(
    "run",
    "--detach",
    "--name",
    container,
    "--network",
    network,
    "--network-alias",
    "parser",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,nodev,size=64m",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "--user",
    "1000:1000",
    "--memory",
    "1g",
    "--memory-swap",
    "1g",
    "--cpus",
    "1",
    "--pids-limit",
    "64",
    "--env",
    "PARSER_TOKEN=" + token,
    "--env",
    "HOME=/tmp",
    image,
    "node",
    "--import",
    "tsx",
    "src/parser-server.ts",
  );
  service = true;
  const inspect = JSON.parse(docker("inspect", container))[0],
    h = inspect.HostConfig;
  assert.equal(h.ReadonlyRootfs, true);
  assert.deepEqual(h.CapDrop, ["ALL"]);
  assert.ok(h.SecurityOpt.includes("no-new-privileges:true"));
  assert.equal(h.Memory, 1073741824);
  assert.equal(h.MemorySwap, 1073741824);
  assert.equal(h.NanoCpus, 1e9);
  assert.equal(h.PidsLimit, 64);
  assert.equal(inspect.Config.User, "1000:1000");
  assert.equal(
    Object.keys(inspect.NetworkSettings.Ports || {}).filter(
      (k) => inspect.NetworkSettings.Ports[k],
    ).length,
    0,
  );
  assert.equal(
    JSON.parse(docker("network", "inspect", network))[0].Internal,
    true,
  );
  console.log("PASS container hardening configuration and no published ports");
  console.log(
    docker(
      "exec",
      container,
      "node",
      "--input-type=module",
      "-e",
      `
    import assert from 'node:assert/strict';import {writeFile,readFile,unlink} from 'node:fs/promises';import {connect} from 'node:net';
    assert.equal(process.getuid(),1000);
    assert.equal(Object.keys(process.env).some(k=>/^(MODEL_|ANTHROPIC_|DATABASE_URL$|S3_)/.test(k)),false);
    const status=await readFile('/proc/self/status','utf8');assert.match(status,/CapEff:\\s+0+\\s/);assert.match(status,/NoNewPrivs:\\s+1/);
    await assert.rejects(()=>writeFile('/app/parser-write-check','no'),e=>e.code==='EROFS'||e.code==='EACCES');
    await writeFile('/tmp/parser-write-check','temporary');await unlink('/tmp/parser-write-check');
    await new Promise((resolve,reject)=>{const s=connect({host:'1.1.1.1',port:443});s.setTimeout(2000);s.on('connect',()=>{s.destroy();reject(Error('Unexpected external egress'));});s.on('error',()=>resolve());s.on('timeout',()=>{s.destroy();resolve();});});
    console.log('PASS actual nonroot/capabilities/no-new-privileges/read-only/tmpfs/no-business-credentials/external-egress-refused');
  `,
    ),
  );
  console.log(
    docker(
      "run",
      "--rm",
      "--network",
      network,
      "--env",
      "NODE_ENV=test",
      "--env",
      "PARSER_URL=http://parser:4320",
      "--env",
      "PARSER_TOKEN=" + token,
      image,
      "node",
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
    import assert from 'node:assert/strict';import {parseAttachment} from './src/parse-attachment.ts';import sharp from 'sharp';import JSZip from 'jszip';import PptxGenJS from 'pptxgenjs';
    for(let n=0;;n++){try{const r=await fetch('http://parser:4320');assert.equal(r.status,401);break;}catch(e){if(n>30)throw e;await new Promise(r=>setTimeout(r,100));}}
    assert.match((await parseAttachment('source.md',Buffer.from('Private parser source requirements'))).text,/Private parser/);
    const png=await sharp({create:{width:16,height:8,channels:3,background:'#abcdef'}}).png().toBuffer();assert.equal((await parseAttachment('ref.png',png)).kind,'image');
    const zip=new JSZip();zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Container source document</w:t></w:r></w:p></w:body></w:document>');
    assert.match((await parseAttachment('source.docx',await zip.generateAsync({type:'nodebuffer'}))).text,/Container source/);
    const deck=new PptxGenJS();deck.addSlide().addText('Container editable source',{x:1,y:1,w:7,h:1});assert.match((await parseAttachment('source.pptx',Buffer.from(await deck.write({outputType:'nodebuffer'})))).text,/Container editable/);
    await assert.rejects(()=>parseAttachment('bad.png',Buffer.from('bad')),/422/);
    console.log('PASS real HTTP parsing in hardened container: MD, PNG, DOCX, PPTX; corrupt input rejected');
  `,
    ),
  );
  console.log(
    "Parser container verification passed. This is not a public deployment, live model test or total network isolation from the app.",
  );
} finally {
  if (service) docker("rm", "--force", container);
  if (net) docker("network", "rm", network);
}
