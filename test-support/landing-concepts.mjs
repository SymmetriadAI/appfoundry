import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function setConceptMode(t, setting) {
  const prior = process.env.APPFOUNDRY_VISUAL_CONCEPT;
  if (setting === undefined) delete process.env.APPFOUNDRY_VISUAL_CONCEPT;
  else process.env.APPFOUNDRY_VISUAL_CONCEPT = setting;
  t.after(() => {
    if (prior === undefined) delete process.env.APPFOUNDRY_VISUAL_CONCEPT;
    else process.env.APPFOUNDRY_VISUAL_CONCEPT = prior;
  });
}

export const conceptThread = index => '55555555-5555-4555-8555-55555555555' + index;

export async function conceptFixture(home, images) {
  const refs = [];
  for (const [index, image] of images.entries()) {
    const thread = conceptThread(index);
    const dir = join(home, 'generated_images', thread);
    const path = join(dir, 'full.concept.png');
    await mkdir(dir, { recursive: true });
    await writeFile(path, image);
    refs.push({ thread, path, label: 'Study ' + index, prompt: 'Model selected composition number ' + index });
  }
  // This code executes inside the test CLI process, checking actual argument order and prompt text.
  return `
const refs = ${JSON.stringify(refs)};
const schema = JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8'));
if (prompt.includes('Image description JSON:')) {
  assert.ok(args.includes('read-only') && args.includes('image_generation'));
  const description = JSON.parse(prompt.split('Image description JSON:')[1]);
  const ref = refs.find(r=>r.prompt===description);
  assert.ok(ref);
  console.log(JSON.stringify({type:'thread.started',thread_id:ref.thread}));
  fs.writeFileSync(outPath, JSON.stringify({summary:ref.label,questions:[]}));
  process.exit(0);
}
function inspectConcepts(data) {
  const attachments=args.flatMap((arg,i)=>arg==='--image'?[args[i+1]]:[]);
  const offset=data.visualSelfReview?.imageOrder.length ?? 0;
  assert.equal(data.visualConcepts.references.length,refs.length);
  for (const [i,ref] of refs.entries()) {
    assert.equal(data.visualConcepts.references[i].attachment,offset+i+1);
    assert.equal(fs.realpathSync(attachments[offset+i]),fs.realpathSync(ref.path));
  }
  if (!data.visualSelfReview) assert.ok(schema.required.includes('conceptDecisions'));
}
`;
}
