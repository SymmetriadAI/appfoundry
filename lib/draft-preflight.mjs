// Ship the pure structural checks into an isolated new-project checkout. This
// is author feedback only. The host always validates the actual output again.
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { assert, paths, replaceWorkerOutput, within } from './stage-files.mjs';

// Internal drafts also contain generated rule witnesses. Keep the public
// confirmed-spec import limit separate from this worker output limit.
export const draftLimit = 1024 * 1024;
const path = '.appfoundry/check-draft.mjs';
export const draftGuide = `Before returning authored files run node ${path} and address its diagnostics in place. It checks the draft locally, without approving it. Use node ${path} --ledger to print only the exact source IDs and clauses after writing PRODUCT.md. The helper is worker-owned. Do not edit, copy or remove it. Produce compact JSON below 1 MiB. For a large graph use a temporary local script to assemble consistent IDs, feature-specific facts, role checks and source links, removing scratch files before returning. Avoid generic or tautological assertions. Include complete user-facing vocabulary, navigation, examples, local sample data and policies in the handoff. Each approval-critical decision must reference the precise clause supporting it. Preserve earlier decisions during repair. Only actual unresolved product choices should remain open.`;

// Restore only editable inputs. The caller still validates and independently
// reviews the resulting draft before it can request a new confirmation.
export async function restoreDiscoveryDraft({cwd,run,stage,recovery,recoveryFeedback},generate) {
  assert(stage === 'discovery' && run.mode === 'new' && run.requirementsPolicy === 2 &&
    !run.specification && !run.planDigest, 'Cannot replace an approved specification.');
  for (const name of ['brief.json','PRODUCT.md']) {
    assert(typeof recovery?.[name] === 'string' && recovery[name].trim(), 'Missing recovery input ' + name);
  }
  await mkdir(join(cwd,'.appfoundry'), {recursive:true});
  await replaceWorkerOutput(cwd, paths.brief, recovery['brief.json']);
  await replaceWorkerOutput(cwd, paths.product, recovery['PRODUCT.md']);
  if (recoveryFeedback) {
    const repaired = await generate(recoveryFeedback + '\nResume the interrupted repair. Recheck old diagnostics with the current local preflight. Preserve all agreed behavior. Check decision provenance across the whole draft, separating user-confirmed choices from narrower PRD-only conventions. Avoid introducing new requirements. Finish all applicable findings in one pass and use open decisions for remaining product questions.');
    assert(!repaired.response.questions.length, '修正规格时请使用 open 决策。');
  }
}

let bundled;
async function checker() {
  const result = await build({
    stdin: {
      contents: `
        import { readFileSync } from 'node:fs';
        import { inspectRequirements } from './requirements.mjs';
        import { prepareWebBrief } from './web-mapping.mjs';
        import { compileAssurance, sourceLedger } from './assurance.mjs';
        import { requireRuleCoverage } from './rule-coverage.mjs';
        import { requireIndustry, industryCandidates } from './industry-rules.mjs';
        import { flowExamples, prepareFlowBrief } from './user-flows.mjs';
        function check(input) {
          const { run, revision, webLocalization } = input;
          const productMarkdown = readFileSync('.appfoundry/PRODUCT.md','utf8');
          if (process.argv.includes('--ledger')) return sourceLedger(run, productMarkdown);
          const raw = readFileSync('.appfoundry/brief.json');
          if (raw.byteLength > ${draftLimit}) throw Error('brief.json exceeds 1 MiB');
          let brief = JSON.parse(raw);
          if (process.argv.includes('--select-flows')) {
            const choices = process.argv.slice(process.argv.indexOf('--select-flows') + 1).map(value => {
              const [feature, id, extra] = value.split('=');
              if (!feature || !id || extra !== undefined) throw Error('Use --select-flows feature=template ...');
              return { feature, id };
            });
            return prepareFlowBrief(brief, run, choices).preparedBrief;
          }
          if (process.argv.includes('--industry')) return industryCandidates(run, brief);
          if (process.argv.includes('--flows')) return flowExamples(industryCandidates(run, brief), [], run, brief);
          if (run.protocolVersion >= 25 && run.platforms.includes('web')) {
            const mapped = prepareWebBrief(brief, productMarkdown, run);
            if (process.argv.includes('--web-mapping')) return mapped;
            brief = mapped.preparedBrief;
          }
          const report = inspectRequirements(brief, run);
          const tables = report.decisionTables && { decisionTables: report.decisionTables };
          if (report.questions.length) return { pending: report.questions, ...tables };
          const result = compileAssurance({ brief, productMarkdown, revision }, run, report, webLocalization);
          requireRuleCoverage(report.rows);
          if (run.protocolVersion >= 17) requireIndustry(report.industry);
          return { features: report.rows.length, sources: result.ledger.length, pending: [], ...tables,
            ...(report.webCoverage && { webCoverage: report.webCoverage }),
            ...(report.webOutcomes && { webOutcomes: report.webOutcomes }) };
        }
        try { console.log(JSON.stringify(check(JSON.parse(process.argvInput)))); }
        catch (error) { console.error(error.message); process.exitCode = 1; }
      `,
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    }, bundle: true, format: 'esm', platform: 'node', target: 'node22', write: false, minify: true,
  });
  return result.outputFiles[0].text;
}

export async function withDraftPreflight(cwd, run, webLocalization, invoke) {
  const { idea, protocolVersion, platforms, mode, market, scopeTopics, conversation } = run;
  const input = { run: { idea, protocolVersion, platforms, mode, market, scopeTopics, conversation },
    revision: (run.requirementsRevision ?? 0) + 1, webLocalization };
  bundled ??= checker();
  const script = 'process.argvInput=' + JSON.stringify(JSON.stringify(input)) + ';\n' + await bundled;
  await mkdir(join(cwd, '.appfoundry'), { recursive: true });
  await within(cwd, '.appfoundry', { directory: true });
  const file = join(cwd, path);
  await writeFile(file, script, { flag: 'wx', mode: 0o600 });
  try { return await invoke(); }
  finally { await unlink(await within(cwd, path)); }
}
