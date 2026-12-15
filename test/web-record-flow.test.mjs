import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { savedEventsSpec } from '../examples/industry/saved-events.mjs';
import { createController } from '../lib/engine.mjs';
import { launchChromium } from '../lib/browser-host.mjs';
import { traceRequirements } from '../lib/requirements.mjs';
import { sealScenarios } from '../lib/scenario-plan.mjs';
import { paths } from '../lib/stage-files.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { recordProject, recordRun as run } from '../test-support/record-project.mjs';

// The fixture uses document navigation and real origin-scoped storage.
// Each failure changes exactly one behavior of the same little application.
const library = (fault, title = 'Event title') => `<!doctype html>
  <meta charset="utf-8">
  <main></main>
  <script>
    const fault = ` + JSON.stringify(fault) + `;
    const main = document.querySelector("main");
    const events = JSON.parse(localStorage.getItem("events") || "[]");
    const caption = iso => new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC", dateStyle: "long"
    }).format(new Date(iso));
    function time(iso) {
      const node = document.createElement("time");
      node.dateTime = iso;
      node.textContent = caption(iso);
      return node;
    }
    if (location.pathname === "/reading") {
      main.innerHTML = '<input aria-label="Title"><button aria-label="Day">Choose</button><dialog></dialog>' +
        '<button id="save">Save</button><button id="clear">Clear all</button><section aria-label="Saved events"></section>';
      const title = main.querySelector("input"), day = main.querySelector("button");
      const calendar = main.querySelector("dialog"), saved = main.querySelector("section");
      day.onclick = () => {
        if (events.length && fault === "changed-title") title.value = "Different title";
        calendar.showModal();
      };
      for (let offset = 0; offset < 4; offset++) {
        const iso = new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
        const pick = document.createElement("button");
        pick.textContent = iso;
        pick.onclick = () => { day.replaceChildren(time(iso)); calendar.close(); };
        calendar.append(pick);
      }
      function persist(change) {
        if (change !== fault) localStorage.setItem("events", JSON.stringify(events));
        render();
      }
      function render() {
        saved.replaceChildren();
        if (!events.length) {
          saved.textContent = "No saved events";
          return;
        }
        const list = document.createElement("ul");
        for (const event of events) {
          const row = document.createElement("li");
          const link = document.createElement("a");
          link.href = "/detail/" + event.iso;
          const stamp = time(event.iso);
          if (fault.startsWith("description")) {
            stamp.id = "date-" + event.iso;
            link.textContent = event.title;
            const match = fault === "description-swapped" ? events[0].iso : event.iso;
            link.setAttribute("aria-describedby", "date-" + match);
            if (fault === "description-missing") link.removeAttribute("aria-describedby");
            if (fault === "description-hidden") stamp.setAttribute("aria-hidden", "true");
            if (fault === "description-duplicate") {
              const copy = stamp.cloneNode(true);
              copy.hidden = true;
              row.append(copy);
            }
            row.append(link, stamp);
          } else {
            link.append(event.title + " ", stamp);
            row.append(link);
          }
          const remove = document.createElement("button");
          remove.textContent = "Remove";
          remove.onclick = () => {
            if (fault === "remove-all") events.length = 0;
            else events.splice(events.indexOf(event), 1);
            persist("forget-removal");
          };
          row.append(remove);
          list.append(row);
        }
        saved.append(list);
      }
      main.querySelector("#save").onclick = () => {
        const event = { title: title.value, iso: day.querySelector("time").dateTime };
        if (!events.some(e => e.title === event.title && e.iso === event.iso)) events.unshift(event);
        persist("save");
      };
      main.querySelector("#clear").onclick = () => { events.length = 0; persist("forget-clear"); };
      render();
    } else {
      const key = location.pathname.split("/").pop();
      const event = fault.endsWith("latest") ? events[0] : events.find(e => e.iso === key);
      main.innerHTML = '<p role="status" aria-label="${title}"></p><p role="status" aria-label="Day"></p>' +
        '<a href="/reading">Events</a>';
      main.children[0].textContent = event.title;
      main.children[1].append(time(fault === "wrong-day" ? "2000-01-01" : event.iso));
    }
  </script>`;

async function runLibrary(t, brief, acceptance, title) {
  const cwd = await mkdtemp(join(tmpdir(), 'af-records-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  await sealScenarios(cwd, run, brief, { acceptance, requirements: traceRequirements(brief, run, acceptance) });
  await copyFile(new URL('../lib/feature-probe.mjs', import.meta.url), join(cwd, paths.featureProbe));
  const worker = await import(pathToFileURL(join(cwd, paths.scenarioRunner)));
  const plan = JSON.parse(await readFile(join(cwd, paths.scenarioPlan), 'utf8'));
  const scenario = plan.scenarios.find(s => s.input.journey?.steps.some(step => step.action === 'openRecord'));
  const browser = await launchChromium();
  t.after(() => browser.close());
  return async (fault, step, reason) => {
    const adapter = {
      async openJourney(args) {
        assert.deepEqual(args, { actor: 'reader', state: 'ready', route: '/reading', locale: 'en' });
        const page = await browser.newPage();
        await page.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html', body: library(fault, title) }));
        await page.goto('http://localhost/reading');
        return { page, close: () => page.close() };
      },
    };
    const result = worker.exercise(adapter, plan, scenario);
    if (step) await assert.rejects(result, error => {
      assert.deepEqual(worker.journeyStop(scenario.input.journey, error), { step, reason }, fault + ' ' + error.message);
      assert.doesNotMatch(error.message, /Letters|localhost|\d{4}-\d\d-\d\d/);
      return true;
    });
    else await result;
    assert.equal(browser.contexts().length, 0);
  };
}

const options = { skip: chromiumUnavailable, timeout: 60000 };

test('sealed journeys detect latest-item substitution and forgotten writes on real reloads', options, async t => {
  const { brief, acceptance } = recordProject();
  const exercise = await runLibrary(t, brief, acceptance);
  await exercise('none');
  await exercise('changed-title', 11, 'record-difference');
  await exercise('latest', 14, 'mismatch');
  await exercise('remove-all', 18, 'not-found');
  await exercise('forget-removal', 20, 'record-set');
  await exercise('forget-clear', 24, 'unexpected-visible');
});

test('the PRD-derived path checks original values after navigating through a real saved link', options, async t => {
  const { preparedBrief } = await createController().assess_requirements(savedEventsSpec());
  const exercise = await runLibrary(t, preparedBrief, recordProject().acceptance, 'Title');
  await exercise('none');
  await exercise('wrong-day', 10, 'mismatch');
});

test('a generated two-save journey rejects substitutions and uncontrolled differences', options, async t => {
  const { preparedBrief } = await createController().assess_requirements(savedEventsSpec('pair'));
  const exercise = await runLibrary(t, preparedBrief, recordProject().acceptance, 'Title');
  await exercise('none');
  await exercise('changed-title', 14, 'record-difference');
  await exercise('latest', 17, 'mismatch');
});

test('the visible date description identifies one of two links sharing a name', options, async t => {
  const { preparedBrief } = await createController().assess_requirements(savedEventsSpec('described'));
  const exercise = await runLibrary(t, preparedBrief, recordProject().acceptance, 'Title');
  await exercise('description');
  await exercise('description-latest', 17, 'mismatch');
  await exercise('description-swapped', 14, 'mismatch');
  for (const problem of ['missing', 'hidden', 'duplicate']) await exercise('description-' + problem, 7, 'mismatch');
});
