import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { invokeCodex } from './codex.mjs';
import { captureName, landingCase, landingRoot, portableLandingMarkdown, qaPath, qaWidths } from './landing-pipeline.mjs';
import { assert, artifact, describes, replaceWorkerOutput, within } from './stage-files.mjs';

const fields = ['product', 'audience', 'value', 'action', 'confusion', 'composition'];
const responseSchema = {
  type: 'object', properties: Object.fromEntries(fields.map(key => [key, { type: 'string' }])),
  required: fields, additionalProperties: false,
};

export async function createCaptureDirectory(cwd) {
  const parent = await within(cwd, landingRoot, { directory: true });
  return mkdtemp(join(parent, 'capture-'));
}

export async function reviewLandingCaptures(context, pages, directory) {
  const { cwd } = context;
  await within(cwd, relative(await realpath(cwd), directory), { directory: true });
  const artifacts = [], findings = [], sections = [];
  const scratch = await mkdtemp(join(tmpdir(), 'appfoundry-visitor-'));
  try {
    for (const page of pages) {
      const shots = [];
      for (const width of qaWidths) {
        const name = captureName(page, width);
        try {
          const source = await within(directory, name, { minBytes: 45, maxBytes: 16 * 1024 * 1024 });
          const bytes = await readFile(source);
          assert(bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
            bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.readUInt32BE(16) === width &&
            bytes.readUInt32BE(20) > 0 && bytes.subarray(-8, -4).toString('ascii') === 'IEND', 'Invalid screenshot dimensions or PNG.');
          const path = landingRoot + '/' + name;
          await replaceWorkerOutput(cwd, path, bytes);
          artifacts.push({ path, label: page.title + ' · ' + width + 'px', kind: 'image' });
          shots.push(source);
        } catch (error) {
          findings.push({ kind: 'ui', criterionId: landingCase(page), evidencePath: qaPath, line: 1,
            message: `Missing or invalid current browser evidence for ${page.route} at ${width}px. ${error.message}` });
        }
      }
      if (shots.length === qaWidths.length) {
        // A fresh directory and no project brief keep this first impression independent of the author's intent.
        const answer = await invokeCodex({
          ...context, cwd: scratch, skipGitCheck: true, sandbox: 'read-only', images: shots, responseSchema,
          parseResponse: value => {
            assert(fields.every(key => describes(value[key])), 'Incomplete independent visitor critique.');
            return value;
          },
          prompt: 'You are a first-time visitor. Inspect only the three attached desktop, tablet and phone captures. Use no tools or files. Answer in the language of the page. What is the product, audience, benefit and likely next action? What is confusing? Describe how the first two post-hero sections hand off to each other and what recognizable product input, state, or result is shown. Distinguish an evidence gap from a visual preference. Describe specific composition, readability and rhythm issues, or why they work. If the masthead shows a logo, note any visible clipping, distortion, unwanted backing, or duplicate lettering. Mark uncertain answers explicitly. Do not infer interaction success from images. Your answers go into a file. Omit greetings, sign-offs and persona markers.',
        });
        sections.push('## ' + page.route, '', ...fields.map(key => '**' + key + '** — ' + answer[key]), '',
          ...qaWidths.map(width => '[' + width + 'px](' + captureName(page, width) + ')'), '');
      }
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return { sections, artifacts, findings };
}

export async function writeLandingReport(cwd, result, visual, previous) {
  const earlier = previous?.review?.findings?.filter(item => item.criterionId?.startsWith('landing-visual-')) ?? [];
  const lines = ['# Landing page QA', '', 'Tested commit: ' + (result.testedCommit ?? 'unknown'),
    'Recorded: ' + result.recordedAt, 'Outcome: ' + (result.passed == null ? 'pending review' : result.passed ? 'passed' : 'blocked'), '',
    ...result.evidence.map(item => '- ' + item.id + ' · ' + (item.passed ? 'passed' : 'failed')), '',
    ...visual.sections, ...(earlier.length ? ['## Previous review', '', ...earlier.map(issue => '- ' + issue.criterionId + ' · ' + issue.message), '', '## Current review', ''] : []),
    result.review?.summary ?? 'Visitor and acceptance review pending.',
    ...(result.review?.findings ?? []).map(issue => '- ' + issue.criterionId + ' · ' + issue.message)];
  await replaceWorkerOutput(cwd, qaPath, portableLandingMarkdown(lines.join('\n'), cwd));
  return artifact(cwd, qaPath, 'Landing Page 视觉验收');
}
